package serve

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"echomail.local/helper/internal/convex"
	"echomail.local/helper/internal/vault"
)

// Extra registers extra routes on the authenticated mux (every request through it has passed auth).
type Extra func(mux *http.ServeMux, deps Deps)

// Deps is what an Extra gets from the server.
type Deps struct {
	// Ctx is cancelled when the server shuts down; use it for background work.
	Ctx context.Context
	Log *slog.Logger
	// Config is the startup config with Token and Key cleared.
	Config Config
	// Convex is a client for Config.ConvexURL.
	Convex *convex.Client
	// OpenBlob opens a blob through the encrypted cache (fetching and caching it on a miss).
	// kind is "body" or "att". Errors: ErrNotFound, ErrNoSession, or a fetch error.
	OpenBlob func(ctx context.Context, sessionToken, kind, id string) (*Blob, error)
	// OpenAttachment is OpenBlob for kind "att", returning the body and its content type.
	OpenAttachment func(ctx context.Context, sessionToken, id string) (io.ReadCloser, string, error)
}

// Blob is an open blob. Body must be closed.
type Blob struct {
	Body        io.ReadCloser
	ContentType string
	Size        int64 // -1 when unknown
	Hit         bool  // served from the cache
}

var (
	// ErrNotFound means Convex has no such blob (for this session).
	ErrNotFound = errors.New("not found")
	// ErrNoSession means a cache miss needs Convex but no session token was given.
	ErrNoSession = errors.New("missing session")
)

// SessionToken returns the request's X-Echo-Session header.
func SessionToken(r *http.Request) string { return r.Header.Get("X-Echo-Session") }

// WriteJSON writes v as JSON with the given status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// WriteError writes {"error": msg}.
func WriteError(w http.ResponseWriter, status int, msg string) {
	WriteJSON(w, status, map[string]string{"error": msg})
}

type server struct {
	ctx     context.Context
	cfg     Config
	token   []byte
	log     *slog.Logger
	network string
	addr    string

	blobs  *vault.Store
	imgs   *vault.Store
	kv     *vault.KV
	convex *convex.Client
	// storage fetches signed storage URLs (no redirects).
	storage *http.Client
	img     *imageProxy
	drag    *dragDirs

	urls *urlBatcher

	fmu      sync.Mutex
	flights  map[string]*flight
	prefetch chan struct{}
	bg       sync.WaitGroup
}

func newServer(ctx context.Context, cfg Config, rawKey []byte, log *slog.Logger, o Options) (*server, error) {
	key, err := vault.NewKey(rawKey)
	if err != nil {
		return nil, err
	}
	for _, d := range []string{cfg.CacheDir, cfg.StateDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	blobs, err := vault.OpenStore(filepath.Join(cfg.CacheDir, "blob"), key, cfg.MaxBlobBytes, 0)
	if err != nil {
		return nil, err
	}
	imgs, err := vault.OpenStore(filepath.Join(cfg.CacheDir, "img"), key, cfg.MaxImgBytes, imgMaxAge)
	if err != nil {
		return nil, err
	}
	kv, err := vault.OpenKV(filepath.Join(cfg.CacheDir, "kv"), key)
	if err != nil {
		return nil, err
	}
	drag, err := newDragDirs(cfg.DragDir)
	if err != nil {
		return nil, err
	}
	storage := o.storageClient
	if storage == nil {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.ResponseHeaderTimeout = 30 * time.Second
		tr.MaxIdleConnsPerHost = 16
		tr.ForceAttemptHTTP2 = true
		tr.IdleConnTimeout = 30 * time.Second
		storage = &http.Client{Transport: tr}
	}
	storage.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// Convex: one warm pool (HTTP/2 when offered), so back-to-back actions skip new TLS handshakes.
	ct := http.DefaultTransport.(*http.Transport).Clone()
	ct.ForceAttemptHTTP2 = true
	ct.MaxIdleConns = 32
	ct.MaxIdleConnsPerHost = 16
	ct.IdleConnTimeout = 90 * time.Second
	cc := &http.Client{Timeout: 30 * time.Second, Transport: ct}
	s := &server{
		ctx: ctx, cfg: cfg, token: []byte(cfg.Token), log: log,
		blobs: blobs, imgs: imgs, kv: kv, drag: drag,
		convex:   convex.New(cfg.ConvexURL, cc),
		storage:  storage,
		flights:  map[string]*flight{},
		prefetch: make(chan struct{}, 4),
	}
	s.img = newImageProxy(ctx, imgs, log, o.imgLookup, o.imgBlocked)
	s.urls = newURLBatcher(ctx, s.resolveURLs)
	return s, nil
}

func (s *server) wait() { s.bg.Wait(); s.img.wg.Wait() }

func (s *server) deps() Deps {
	return Deps{
		Ctx: s.ctx, Log: s.log, Config: s.cfg.public(), Convex: s.convex,
		OpenBlob: s.openBlob,
		OpenAttachment: func(ctx context.Context, sess, id string) (io.ReadCloser, string, error) {
			b, err := s.openBlob(ctx, sess, "att", id)
			if err != nil {
				return nil, "", err
			}
			return b.Body, b.ContentType, nil
		},
	}
}

func (s *server) handler(extra []Extra) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/blob/{kind}/{id}", s.handleBlob)
	mux.HandleFunc("POST /v1/blob/prefetch", s.handlePrefetch)
	mux.HandleFunc("GET /v1/img", s.img.handle)
	mux.HandleFunc("POST /v1/save", s.handleSave)
	mux.HandleFunc("POST /v1/drag", s.handleDrag)
	mux.HandleFunc("GET /v1/kv/{ns}", s.handleKVList)
	mux.HandleFunc("DELETE /v1/kv/{ns}", s.handleKVClear)
	mux.HandleFunc("GET /v1/kv/{ns}/{key}", s.handleKVGet)
	mux.HandleFunc("PUT /v1/kv/{ns}/{key}", s.handleKVPut)
	mux.HandleFunc("DELETE /v1/kv/{ns}/{key}", s.handleKVDelete)
	mux.HandleFunc("DELETE /v1/cache", s.handleWipe)
	mux.HandleFunc("GET /v1/stats", s.handleStats)
	d := s.deps()
	for _, x := range extra {
		x(mux, d)
	}
	return s.auth(mux)
}

// auth checks the token (401), and in TCP mode the Host and Origin headers (403).
func (s *server) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Echo-Token")), s.token) != 1 {
			WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		if s.network == "tcp" {
			if _, has := r.Header["Origin"]; has || r.Host != s.addr {
				WriteError(w, http.StatusForbidden, "forbidden")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func validID(id string) bool { return vault.ValidName(id) && id != "." && id != ".." }

func decodeBody(r *http.Request, max int64, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, max))
	return dec.Decode(v)
}

// --- kv ---

const maxKVValue = 256 << 20

func (s *server) kvErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, vault.ErrBadName):
		WriteError(w, http.StatusBadRequest, "invalid name")
	case errors.Is(err, vault.ErrNotFound):
		WriteError(w, http.StatusNotFound, "not found")
	case errors.Is(err, vault.ErrTooLarge):
		WriteError(w, http.StatusRequestEntityTooLarge, "too large")
	case errors.Is(err, vault.ErrCorrupt):
		WriteError(w, http.StatusNotFound, "not found")
	default:
		s.log.Warn("kv error", "err", err)
		WriteError(w, http.StatusInternalServerError, "storage error")
	}
}

func (s *server) handleKVList(w http.ResponseWriter, r *http.Request) {
	ns := r.PathValue("ns")
	keys, err := s.kv.List(ns)
	if err != nil {
		s.kvErr(w, err)
		return
	}
	if r.URL.Query().Get("values") != "1" {
		WriteJSON(w, http.StatusOK, map[string]any{"keys": keys})
		return
	}
	// The whole namespace in one response (values are UTF-8 text): loading kept mail is one round trip, not one per
	// entry. Entries that vanish or fail to open meanwhile are skipped.
	type entry struct {
		Key   string `json:"key"`
		MTime int64  `json:"mtime"`
		Value string `json:"value"`
	}
	out := make([]entry, 0, len(keys))
	var total int64
	for _, k := range keys {
		if total+k.Size > maxKVBatch {
			break // the cap holds before reading, not after
		}
		v, err := s.kv.Get(ns, k.Key)
		if err != nil {
			continue
		}
		b, err := io.ReadAll(io.LimitReader(v, maxKVValue+1))
		v.Close()
		if err != nil || int64(len(b)) > maxKVValue {
			continue
		}
		total += int64(len(b))
		out = append(out, entry{Key: k.Key, MTime: v.MTime, Value: string(b)})
	}
	WriteJSON(w, http.StatusOK, map[string]any{"entries": out})
}

// maxKVBatch caps one ?values=1 response.
const maxKVBatch = 256 << 20

func (s *server) handleKVClear(w http.ResponseWriter, r *http.Request) {
	if err := s.kv.Clear(r.PathValue("ns")); err != nil {
		s.kvErr(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleKVGet(w http.ResponseWriter, r *http.Request) {
	v, err := s.kv.Get(r.PathValue("ns"), r.PathValue("key"))
	if err != nil {
		s.kvErr(w, err)
		return
	}
	defer v.Close()
	h := w.Header()
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Content-Length", strconv.FormatInt(v.Size, 10))
	h.Set("Cache-Control", "no-store")
	h.Set("X-Echo-Mtime", strconv.FormatInt(v.MTime, 10))
	streamOut(w, v)
}

func (s *server) handleKVPut(w http.ResponseWriter, r *http.Request) {
	n, err := s.kv.Put(r.PathValue("ns"), r.PathValue("key"), r.Body, maxKVValue, time.Now().UnixMilli())
	if err != nil {
		s.kvErr(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "size": n})
}

func (s *server) handleKVDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.kv.Delete(r.PathValue("ns"), r.PathValue("key")); err != nil {
		s.kvErr(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleWipe(w http.ResponseWriter, r *http.Request) {
	s.blobs.Wipe()
	s.imgs.Wipe()
	if err := s.kv.Wipe(); err != nil {
		s.kvErr(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleStats(w http.ResponseWriter, r *http.Request) {
	bb, bc := s.blobs.Stats()
	ib, ic := s.imgs.Stats()
	kb, kc := s.kv.Stats()
	WriteJSON(w, http.StatusOK, map[string]int64{
		"blobBytes": bb, "blobCount": int64(bc),
		"imgBytes": ib, "imgCount": int64(ic),
		"kvBytes": kb, "kvCount": int64(kc),
	})
}

var copyPool = sync.Pool{New: func() any { b := make([]byte, 32<<10); return &b }}

// streamOut copies body to the response; a mid-stream failure aborts the connection so the client
// can't mistake a truncated body for a complete one.
func streamOut(w http.ResponseWriter, body io.Reader) int64 {
	bp := copyPool.Get().(*[]byte)
	defer copyPool.Put(bp)
	n, err := io.CopyBuffer(w, body, *bp)
	if err != nil {
		panic(http.ErrAbortHandler)
	}
	return n
}
