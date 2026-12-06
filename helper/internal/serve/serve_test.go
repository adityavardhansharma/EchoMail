package serve

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// --- fakes ---

type fakeBackend struct {
	storage *httptest.Server
	convex  *httptest.Server
	mu      sync.Mutex
	blobs   map[string][]byte
	hits    atomic.Int64
	calls   atomic.Int64
	gate    chan struct{} // when set, storage writes 1 MiB (or all, if smaller) then waits
	started chan struct{}
}

func newBackend(t *testing.T) *fakeBackend {
	b := &fakeBackend{blobs: map[string][]byte{}}
	b.storage = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := strings.TrimPrefix(r.URL.Path, "/obj/")
		b.mu.Lock()
		data, ok := b.blobs[id]
		gate, started := b.gate, b.started
		b.mu.Unlock()
		b.hits.Add(1)
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/x-storage")
		w.Header().Set("Content-Length", fmt.Sprint(len(data)))
		if gate != nil {
			first := min(len(data), 1<<20)
			w.Write(data[:first])
			w.(http.Flusher).Flush()
			if started != nil {
				select {
				case started <- struct{}{}:
				default:
				}
			}
			<-gate
			w.Write(data[first:])
			return
		}
		w.Write(data)
	}))
	b.convex = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b.calls.Add(1)
		var req struct {
			Path string `json:"path"`
			Args struct {
				SessionToken string `json:"sessionToken"`
				Items        []struct{ Kind, ID string }
			} `json:"args"`
		}
		json.NewDecoder(r.Body).Decode(&req)
		if r.URL.Path != "/api/action" || req.Path != "blobs:blobUrls" {
			w.WriteHeader(404)
			io.WriteString(w, `{"status":"error","errorMessage":"no such function"}`)
			return
		}
		if req.Args.SessionToken != "sess" {
			io.WriteString(w, `{"status":"success","value":{"ok":false,"error":"Not signed in."}}`)
			return
		}
		urls := map[string]any{}
		b.mu.Lock()
		for _, it := range req.Args.Items {
			if d, ok := b.blobs[it.ID]; ok {
				urls[it.ID] = map[string]any{"url": b.storage.URL + "/obj/" + it.ID, "contentType": "text/html; charset=utf-8", "size": len(d)}
			}
		}
		b.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"status": "success", "value": map[string]any{"ok": true, "urls": urls}})
	}))
	t.Cleanup(func() {
		b.mu.Lock()
		if b.gate != nil {
			select {
			case <-b.gate:
			default:
				close(b.gate)
			}
		}
		b.mu.Unlock()
		b.storage.Close()
		b.convex.Close()
	})
	return b
}

func (b *fakeBackend) put(id string, data []byte) {
	b.mu.Lock()
	b.blobs[id] = data
	b.mu.Unlock()
}

// --- harness ---

type env struct {
	t      *testing.T
	cfg    map[string]any
	token  string
	ready  readyLine
	stdin  *io.PipeWriter
	done   chan struct{}
	runErr error
	cancel context.CancelFunc
	client *http.Client
	base   string
	be     *fakeBackend
}

func randBytes(n int) []byte {
	b := make([]byte, n)
	rand.Read(b)
	return b
}

func baseConfig(t *testing.T, be *fakeBackend) map[string]any {
	sockDir, err := os.MkdirTemp("", "emh")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(sockDir) })
	dir := t.TempDir()
	c := map[string]any{
		"socket":          filepath.Join(sockDir, "h.sock"),
		"token":           hex.EncodeToString(randBytes(32)),
		"cacheDir":        filepath.Join(dir, "cache"),
		"dragDir":         filepath.Join(dir, "drag"),
		"stateDir":        filepath.Join(dir, "state"),
		"key":             base64.StdEncoding.EncodeToString(randBytes(32)),
		"convexUrl":       "https://example.invalid",
		"maxBlobBytes":    64 << 20,
		"maxImgBytes":     64 << 20,
		"storageHosts":    []string{"127.0.0.1"},
		"someFutureField": map[string]any{"x": 1},
	}
	if be != nil {
		c["convexUrl"] = be.convex.URL
	}
	return c
}

func startEnv(t *testing.T, cfg map[string]any, o Options, be *fakeBackend) *env {
	t.Helper()
	if be != nil && o.storageClient == nil {
		o.storageClient = be.storage.Client()
	}
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	o.Stdin, o.Stdout = inR, outW
	if o.Logger == nil {
		o.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	ctx, cancel := context.WithCancel(context.Background())
	e := &env{t: t, cfg: cfg, token: cfg["token"].(string), stdin: inW, done: make(chan struct{}), cancel: cancel, be: be}
	go func() {
		e.runErr = Run(ctx, o)
		outW.Close()
		close(e.done)
	}()
	line, _ := json.Marshal(cfg)
	go inW.Write(append(line, '\n'))
	sc := bufio.NewScanner(outR)
	if !sc.Scan() {
		t.Fatal("no ready line")
	}
	if err := json.Unmarshal(sc.Bytes(), &e.ready); err != nil {
		t.Fatal(err)
	}
	go io.Copy(io.Discard, outR)
	if !e.ready.Ready {
		inW.Close()
		<-e.done
		return e
	}
	t.Cleanup(e.stop)
	if e.ready.Network == "unix" {
		sock := e.ready.Addr
		e.client = &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sock)
		}}}
		e.base = "http://helper"
	} else {
		e.client = &http.Client{}
		e.base = "http://" + e.ready.Addr
	}
	return e
}

func (e *env) stop() {
	e.stdin.Close()
	select {
	case <-e.done:
	case <-time.After(10 * time.Second):
		e.t.Error("serve did not stop")
	}
	e.cancel()
}

func (e *env) req(method, path string, body io.Reader, hdr ...string) *http.Response {
	e.t.Helper()
	r, _ := http.NewRequest(method, e.base+path, body)
	r.Header.Set("X-Echo-Token", e.token)
	for i := 0; i+1 < len(hdr); i += 2 {
		if hdr[i+1] == "" {
			r.Header.Del(hdr[i])
		} else {
			r.Header.Set(hdr[i], hdr[i+1])
		}
	}
	res, err := e.client.Do(r)
	if err != nil {
		e.t.Fatal(err)
	}
	return res
}

func readAll(t *testing.T, res *http.Response) []byte {
	t.Helper()
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (e *env) stats() map[string]int64 {
	var m map[string]int64
	json.Unmarshal(readAll(e.t, e.req("GET", "/v1/stats", nil)), &m)
	return m
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// --- startup / shutdown ---

func TestHandshakeUnixAndShutdown(t *testing.T) {
	cfg := baseConfig(t, nil)
	e := startEnv(t, cfg, Options{}, nil)
	if !e.ready.Ready || e.ready.Network != "unix" || e.ready.Addr != cfg["socket"] {
		t.Fatalf("%+v", e.ready)
	}
	fi, err := os.Stat(e.ready.Addr)
	if err != nil || fi.Mode().Perm() != 0o600 || fi.Mode()&os.ModeSocket == 0 {
		t.Fatal(fi.Mode(), err)
	}
	if res := e.req("GET", "/v1/stats", nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	e.stdin.Close() // parent died
	select {
	case <-e.done:
		if e.runErr != nil {
			t.Fatal(e.runErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("did not exit on stdin EOF")
	}
	if _, err := os.Stat(e.ready.Addr); !os.IsNotExist(err) {
		t.Fatal("socket not removed")
	}
	for _, d := range []string{"cacheDir", "dragDir", "stateDir"} {
		if _, err := os.Stat(cfg[d].(string)); err != nil {
			t.Error(d, err)
		}
	}
}

func TestShutdownOnCancel(t *testing.T) {
	e := startEnv(t, baseConfig(t, nil), Options{}, nil)
	e.cancel()
	select {
	case <-e.done:
	case <-time.After(5 * time.Second):
		t.Fatal("did not exit on cancel")
	}
	if _, err := os.Stat(e.ready.Addr); !os.IsNotExist(err) {
		t.Fatal("socket not removed")
	}
}

func TestHandshakeBadConfig(t *testing.T) {
	for name, mut := range map[string]func(map[string]any){
		"token":  func(c map[string]any) { c["token"] = "short" },
		"key":    func(c map[string]any) { c["key"] = base64.StdEncoding.EncodeToString(randBytes(16)) },
		"cache":  func(c map[string]any) { c["cacheDir"] = "relative/dir" },
		"convex": func(c map[string]any) { c["convexUrl"] = "ftp://x" },
	} {
		t.Run(name, func(t *testing.T) {
			cfg := baseConfig(t, nil)
			mut(cfg)
			e := startEnv(t, cfg, Options{}, nil)
			if e.ready.Ready || e.ready.Error == "" {
				t.Fatalf("%+v", e.ready)
			}
			if <-e.done; e.runErr == nil {
				t.Fatal("Run should fail")
			}
		})
	}
	// Not JSON at all, and no line.
	for _, in := range []string{"nope\n", ""} {
		var out bytes.Buffer
		err := Run(context.Background(), Options{Stdin: strings.NewReader(in), Stdout: &out, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
		if err == nil || !strings.Contains(out.String(), `"ready":false`) {
			t.Fatalf("%q: %v %s", in, err, out.String())
		}
	}
}

// --- auth ---

func TestAuthUnix(t *testing.T) {
	e := startEnv(t, baseConfig(t, nil), Options{}, nil)
	if res := e.req("GET", "/v1/stats", nil, "X-Echo-Token", ""); res.StatusCode != 401 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/stats", nil, "X-Echo-Token", strings.Repeat("0", 64)); res.StatusCode != 401 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/kv/x", nil, "X-Echo-Token", ""); res.StatusCode != 401 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/stats", nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
}

func TestAuthTCP(t *testing.T) {
	cfg := baseConfig(t, nil)
	cfg["socket"] = ""
	e := startEnv(t, cfg, Options{}, nil)
	if e.ready.Network != "tcp" || !strings.HasPrefix(e.ready.Addr, "127.0.0.1:") {
		t.Fatalf("%+v", e.ready)
	}
	if res := e.req("GET", "/v1/stats", nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/stats", nil, "X-Echo-Token", ""); res.StatusCode != 401 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/stats", nil, "Origin", "https://evil.example"); res.StatusCode != 403 {
		t.Fatal("origin:", res.Status)
	}
	if res := e.req("GET", "/v1/stats", nil, "Origin", "null"); res.StatusCode != 403 {
		t.Fatal("origin null:", res.Status)
	}
	r, _ := http.NewRequest("GET", e.base+"/v1/stats", nil)
	r.Header.Set("X-Echo-Token", e.token)
	r.Host = "evil.example"
	res, err := e.client.Do(r)
	if err != nil || res.StatusCode != 403 {
		t.Fatal("host:", res.Status, err)
	}
	r.Host = "localhost:" + strings.Split(e.ready.Addr, ":")[1]
	res, _ = e.client.Do(r)
	if res.StatusCode != 403 {
		t.Fatal("localhost alias:", res.Status)
	}
}

// --- blobs ---

func blobEnv(t *testing.T) (*env, *fakeBackend) {
	be := newBackend(t)
	return startEnv(t, baseConfig(t, be), Options{}, be), be
}

func TestBlobMissThenHit(t *testing.T) {
	e, be := blobEnv(t)
	small := []byte("<p>hello</p>")
	big := randBytes(3<<20 + 7)
	be.put("m1", small)
	be.put("a1", big)

	res := e.req("GET", "/v1/blob/body/m1", nil, "X-Echo-Session", "sess")
	if got := readAll(t, res); res.StatusCode != 200 || !bytes.Equal(got, small) {
		t.Fatal(res.Status, string(got))
	}
	if res.Header.Get("X-Echo-Cache") != "miss" || res.Header.Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatal(res.Header)
	}
	// Hit, served from the encrypted cache (no session needed).
	res = e.req("GET", "/v1/blob/body/m1", nil)
	if got := readAll(t, res); !bytes.Equal(got, small) || res.Header.Get("X-Echo-Cache") != "hit" || res.ContentLength != int64(len(small)) {
		t.Fatal(res.Header, string(got))
	}
	for range 2 {
		res = e.req("GET", "/v1/blob/att/a1", nil, "X-Echo-Session", "sess")
		if got := readAll(t, res); !bytes.Equal(got, big) {
			t.Fatal("big blob mismatch")
		}
	}
	if res.Header.Get("X-Echo-Cache") != "hit" {
		t.Fatal("second big read should hit")
	}
	if be.hits.Load() != 2 {
		t.Fatal("storage hits", be.hits.Load())
	}
	// The cache file is not plaintext.
	filepath.WalkDir(e.cfg["cacheDir"].(string), func(p string, d os.DirEntry, err error) error {
		if d != nil && !d.IsDir() {
			b, _ := os.ReadFile(p)
			if bytes.Contains(b, small) {
				t.Error("plaintext on disk:", p)
			}
		}
		return nil
	})
	st := e.stats()
	if st["blobCount"] != 2 || st["blobBytes"] < int64(len(big)) {
		t.Fatal(st)
	}
}

func TestBlobErrors(t *testing.T) {
	e, _ := blobEnv(t)
	if res := e.req("GET", "/v1/blob/att/missing", nil, "X-Echo-Session", "sess"); res.StatusCode != 404 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/blob/att/x", nil); res.StatusCode != 401 {
		t.Fatal("no session:", res.Status)
	}
	res := e.req("GET", "/v1/blob/att/x", nil, "X-Echo-Session", "wrong")
	if b := readAll(t, res); res.StatusCode != 404 || !strings.Contains(string(b), "Not signed in.") {
		t.Fatal(res.Status, string(b))
	}
	if res := e.req("GET", "/v1/blob/other/x", nil, "X-Echo-Session", "sess"); res.StatusCode != 404 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/blob/att/..", nil, "X-Echo-Session", "sess"); res.StatusCode == 200 {
		t.Fatal(res.Status)
	}
}

func TestBlobSingleflight(t *testing.T) {
	e, be := blobEnv(t)
	data := randBytes(2<<20 + 5)
	be.put("a", data)
	be.mu.Lock()
	be.gate = make(chan struct{})
	be.started = make(chan struct{}, 1)
	be.mu.Unlock()

	const n = 12
	var wg sync.WaitGroup
	errs := make(chan error, n)
	first := make(chan struct{})
	wg.Go(func() {
		res := e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess")
		close(first)
		if got := readAll(t, res); !bytes.Equal(got, data) {
			errs <- fmt.Errorf("leader body mismatch (%d bytes)", len(got))
		}
	})
	<-be.started // upstream is mid-transfer
	<-first
	for range n - 1 {
		wg.Go(func() {
			res := e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess")
			if got := readAll(t, res); !bytes.Equal(got, data) {
				errs <- fmt.Errorf("follower body mismatch (%d bytes)", len(got))
			}
		})
	}
	time.Sleep(100 * time.Millisecond) // let followers join the flight
	close(be.gate)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	if h := be.hits.Load(); h != 1 {
		t.Fatalf("storage fetched %d times, want 1", h)
	}
	if c := be.calls.Load(); c != 1 {
		t.Fatalf("convex called %d times, want 1", c)
	}
}

func TestBlobClientDisconnectFinishesCache(t *testing.T) {
	e, be := blobEnv(t)
	data := randBytes(3 << 20)
	be.put("a", data)
	be.mu.Lock()
	be.gate = make(chan struct{})
	be.started = make(chan struct{}, 1)
	be.mu.Unlock()

	res := e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess")
	<-be.started
	buf := make([]byte, 1000)
	io.ReadFull(res.Body, buf)
	res.Body.Close() // client goes away mid-download
	time.Sleep(50 * time.Millisecond)
	close(be.gate)
	waitFor(t, "background cache fill", func() bool { return e.stats()["blobCount"] == 1 })
	res = e.req("GET", "/v1/blob/att/a", nil)
	if got := readAll(t, res); !bytes.Equal(got, data) || res.Header.Get("X-Echo-Cache") != "hit" {
		t.Fatal("not cached after disconnect")
	}
	if be.hits.Load() != 1 {
		t.Fatal(be.hits.Load())
	}
}

func TestBlobTooLargeForCacheStillStreams(t *testing.T) {
	be := newBackend(t)
	cfg := baseConfig(t, be)
	cfg["maxBlobBytes"] = 1 << 20
	e := startEnv(t, cfg, Options{}, be)
	data := randBytes(2 << 20)
	be.put("a", data)
	for range 2 {
		if got := readAll(t, e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess")); !bytes.Equal(got, data) {
			t.Fatal("mismatch")
		}
	}
	if st := e.stats(); st["blobCount"] != 0 {
		t.Fatal(st)
	}
}

func TestPrefetch(t *testing.T) {
	e, be := blobEnv(t)
	for _, id := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j"} {
		be.put(id, randBytes(70000))
	}
	readAll(t, e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess"))
	body := `{"kind":"att","ids":["a","b","c","d","e","f","g","h","i","j","b","nope","../x"]}`
	res := e.req("POST", "/v1/blob/prefetch", strings.NewReader(body), "X-Echo-Session", "sess")
	if res.StatusCode != 202 {
		t.Fatal(res.Status)
	}
	waitFor(t, "prefetch", func() bool { return e.stats()["blobCount"] == 10 })
	if h := be.hits.Load(); h != 10 {
		t.Fatal("storage hits", h)
	}
	if res := e.req("POST", "/v1/blob/prefetch", strings.NewReader(body)); res.StatusCode != 401 {
		t.Fatal(res.Status)
	}
	if res := e.req("POST", "/v1/blob/prefetch", strings.NewReader(`{"kind":"x","ids":[]}`), "X-Echo-Session", "sess"); res.StatusCode != 400 {
		t.Fatal(res.Status)
	}
}

func TestStorageURLCheck(t *testing.T) {
	s := &server{cfg: Config{StorageHosts: []string{"r2.cloudflarestorage.com"}}}
	for raw, ok := range map[string]bool{
		"https://acct.r2.cloudflarestorage.com/x?sig=1":   true,
		"https://r2.cloudflarestorage.com/x":              true,
		"https://evilr2.cloudflarestorage.com.attacker/x": false,
		"https://xr2.cloudflarestorage.com/x":             false,
		"http://acct.r2.cloudflarestorage.com/x":          false,
		"https://u:p@acct.r2.cloudflarestorage.com/x":     false,
		"http://127.0.0.1:3210/api/storage/x":             false,
		"file:///etc/passwd":                              false,
	} {
		if err := s.checkStorageURL(raw); (err == nil) != ok {
			t.Errorf("%s: %v", raw, err)
		}
	}
	s.cfg.StorageHosts = nil
	if s.checkStorageURL("https://anything.example/x") != nil || s.checkStorageURL("http://anything.example/x") == nil {
		t.Error("empty storageHosts should accept any https host only")
	}
	s.cfg.AllowLoopbackStorage = true
	for raw, ok := range map[string]bool{
		"http://127.0.0.1:3210/api/storage/x": true,
		"http://localhost:3210/x":             true,
		"http://[::1]:3210/x":                 true,
		"http://10.0.0.1/x":                   false,
		"http://example.com/x":                false,
	} {
		if err := s.checkStorageURL(raw); (err == nil) != ok {
			t.Errorf("loopback %s: %v", raw, err)
		}
	}
}

func TestLoopbackStorageEndToEnd(t *testing.T) {
	// Dev: local backend returns http://127.0.0.1 storage URLs.
	be := newBackend(t)
	plain := httptest.NewServer(be.storage.Config.Handler)
	defer plain.Close()
	be.storage.URL = plain.URL
	cfg := baseConfig(t, be)
	cfg["storageHosts"] = []string{}
	e := startEnv(t, cfg, Options{storageClient: &http.Client{}}, be)
	be.put("a", []byte("dev"))
	if res := e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess"); res.StatusCode != 502 {
		t.Fatal("http storage accepted without allowLoopbackStorage:", res.Status)
	}
	cfg = baseConfig(t, be)
	cfg["allowLoopbackStorage"] = true
	e = startEnv(t, cfg, Options{storageClient: &http.Client{}}, be)
	if got := readAll(t, e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess")); string(got) != "dev" {
		t.Fatal(string(got))
	}
}

// --- save / drag ---

func TestSave(t *testing.T) {
	e, be := blobEnv(t)
	data := randBytes(200000)
	be.put("a", data)
	dir := t.TempDir()
	dest := filepath.Join(dir, "out.bin")
	os.WriteFile(dest, []byte("old"), 0o644)
	res := e.req("POST", "/v1/save", strings.NewReader(fmt.Sprintf(`{"id":"a","dest":%q}`, dest)), "X-Echo-Session", "sess")
	var out struct {
		OK    bool
		Bytes int64
	}
	json.Unmarshal(readAll(t, res), &out)
	if !out.OK || out.Bytes != int64(len(data)) {
		t.Fatal(res.Status, out)
	}
	if got, _ := os.ReadFile(dest); !bytes.Equal(got, data) {
		t.Fatal("content")
	}
	if des, _ := os.ReadDir(dir); len(des) != 1 {
		t.Fatal("temp file left", des)
	}
	for _, d := range []string{"rel/out.bin", filepath.Join(dir, "nope", "x"), dir, dir + "/../x"} {
		res := e.req("POST", "/v1/save", strings.NewReader(fmt.Sprintf(`{"id":"a","dest":%q}`, d)), "X-Echo-Session", "sess")
		if res.StatusCode != 400 {
			t.Error(d, res.Status)
		}
	}
	res = e.req("POST", "/v1/save", strings.NewReader(fmt.Sprintf(`{"id":"missing","dest":%q}`, filepath.Join(dir, "m"))), "X-Echo-Session", "sess")
	if res.StatusCode != 404 {
		t.Fatal(res.Status)
	}
	if _, err := os.Stat(filepath.Join(dir, "m")); err == nil {
		t.Fatal("file created for missing blob")
	}
}

func TestDrag(t *testing.T) {
	be := newBackend(t)
	cfg := baseConfig(t, be)
	dragDir := cfg["dragDir"].(string)
	os.MkdirAll(filepath.Join(dragDir, "stale"), 0o700)
	os.WriteFile(filepath.Join(dragDir, "stale", "x"), []byte("x"), 0o600)
	e := startEnv(t, cfg, Options{}, be)
	if _, err := os.Stat(filepath.Join(dragDir, "stale")); !os.IsNotExist(err) {
		t.Fatal("drag dir not swept on start")
	}
	be.put("a", []byte("attachment"))
	var paths []string
	for i := range 53 {
		res := e.req("POST", "/v1/drag", strings.NewReader(fmt.Sprintf(`{"id":"a","filename":"../../evil %d.txt"}`, i)), "X-Echo-Session", "sess")
		var out struct{ Path string }
		json.Unmarshal(readAll(t, res), &out)
		if res.StatusCode != 200 || filepath.Dir(filepath.Dir(out.Path)) != dragDir || filepath.Base(out.Path) != fmt.Sprintf("evil %d.txt", i) {
			t.Fatal(res.Status, out.Path)
		}
		paths = append(paths, out.Path)
	}
	if got, _ := os.ReadFile(paths[52]); string(got) != "attachment" {
		t.Fatal(string(got))
	}
	if des, _ := os.ReadDir(dragDir); len(des) != 50 {
		t.Fatal("kept", len(des))
	}
	if _, err := os.Stat(paths[0]); !os.IsNotExist(err) {
		t.Fatal("oldest not removed")
	}
}

func TestSafeFilename(t *testing.T) {
	for in, want := range map[string]string{
		"report.pdf":             "report.pdf",
		"../../etc/passwd":       "passwd",
		`C:\Users\x\a.txt`:       "a.txt",
		"...hidden":              "hidden",
		"a<b>c:d\"e|f?g*h":       "a_b_c_d_e_f_g_h",
		"tab\there":              "tab_here",
		"":                       "attachment",
		"..":                     "attachment",
		"CON":                    "_CON",
		"nul.txt":                "_nul.txt",
		"trailing. ":             "trailing",
		strings.Repeat("é", 300): strings.Repeat("é", 120),
	} {
		if got := safeFilename(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}

// --- kv / cache ---

func TestKVEndpoints(t *testing.T) {
	e, be := blobEnv(t)
	put := func(ns, key, v string) *http.Response {
		return e.req("PUT", "/v1/kv/"+ns+"/"+key, strings.NewReader(v))
	}
	if res := put("mail", "thread:1", "one"); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	put("mail", "thread:2", "two!")
	put("other", "x", "y")
	res := e.req("GET", "/v1/kv/mail/thread:1", nil)
	if b := readAll(t, res); string(b) != "one" || res.ContentLength != 3 {
		t.Fatal(string(b))
	}
	var list struct {
		Keys []struct {
			Key   string
			Size  int64
			MTime int64
		}
	}
	json.Unmarshal(readAll(t, e.req("GET", "/v1/kv/mail", nil)), &list)
	if len(list.Keys) != 2 || list.Keys[1].Key != "thread:2" || list.Keys[1].Size != 4 || list.Keys[0].MTime == 0 {
		t.Fatal(list)
	}
	if res := e.req("DELETE", "/v1/kv/mail/thread:1", nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/kv/mail/thread:1", nil); res.StatusCode != 404 {
		t.Fatal(res.Status)
	}
	if res := e.req("GET", "/v1/kv/bad$ns/k", nil); res.StatusCode != 400 {
		t.Fatal(res.Status)
	}
	if res := e.req("PUT", "/v1/kv/ns/"+strings.Repeat("k", 201), strings.NewReader("")); res.StatusCode != 400 {
		t.Fatal(res.Status)
	}
	e.req("DELETE", "/v1/kv/mail", nil)
	json.Unmarshal(readAll(t, e.req("GET", "/v1/kv/mail", nil)), &list)
	if len(list.Keys) != 0 {
		t.Fatal(list)
	}
	// Wipe everything.
	be.put("a", []byte("blob"))
	readAll(t, e.req("GET", "/v1/blob/att/a", nil, "X-Echo-Session", "sess"))
	st := e.stats()
	if st["kvCount"] != 1 || st["blobCount"] != 1 {
		t.Fatal(st)
	}
	if res := e.req("DELETE", "/v1/cache", nil); res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	for k, v := range e.stats() {
		if v != 0 {
			t.Error(k, v)
		}
	}
}

// --- extra hook ---

func TestExtraHook(t *testing.T) {
	be := newBackend(t)
	be.put("a", []byte("via deps"))
	var got Deps
	extra := func(mux *http.ServeMux, d Deps) {
		got = d
		mux.HandleFunc("GET /v1/x/{id}", func(w http.ResponseWriter, r *http.Request) {
			rc, ct, err := d.OpenAttachment(r.Context(), SessionToken(r), r.PathValue("id"))
			if err != nil {
				WriteError(w, 404, err.Error())
				return
			}
			defer rc.Close()
			w.Header().Set("Content-Type", ct)
			io.Copy(w, rc)
		})
	}
	cfg := baseConfig(t, be)
	e := startEnv(t, cfg, Options{Extra: []Extra{extra}}, be)
	if got.Config.Token != "" || got.Config.Key != "" || got.Config.StateDir != cfg["stateDir"] || got.Convex == nil || got.Ctx == nil {
		t.Fatalf("deps %+v", got.Config)
	}
	if res := e.req("GET", "/v1/x/a", nil, "X-Echo-Token", ""); res.StatusCode != 401 {
		t.Fatal("extra routes must be authenticated", res.Status)
	}
	if b := readAll(t, e.req("GET", "/v1/x/a", nil, "X-Echo-Session", "sess")); string(b) != "via deps" {
		t.Fatal(string(b))
	}
}

// --- image proxy ---

type imgServer struct {
	*httptest.Server
	hits    atomic.Int64
	mu      sync.Mutex
	headers []http.Header
	gate    chan struct{}
}

var png1x1, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

func newImgServer(t *testing.T) *imgServer {
	s := &imgServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.hits.Add(1)
		s.mu.Lock()
		s.headers = append(s.headers, r.Header.Clone())
		gate := s.gate
		s.mu.Unlock()
		switch {
		case r.URL.Path == "/ok.png":
			w.Header().Set("Content-Type", "image/PNG; charset=binary")
			http.SetCookie(w, &http.Cookie{Name: "track", Value: "1"})
			w.Write(png1x1)
		case r.URL.Path == "/slow.png":
			<-gate
			w.Header().Set("Content-Type", "image/png")
			w.Write(png1x1)
		case r.URL.Path == "/page.html":
			w.Header().Set("Content-Type", "text/html")
			w.Write([]byte("<html>"))
		case r.URL.Path == "/vector.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Write([]byte("<svg/>"))
		case r.URL.Path == "/huge.png":
			w.Header().Set("Content-Type", "image/png")
			w.Write(make([]byte, imgMaxBytes+1)) // chunked: no Content-Length shortcut
		case r.URL.Path == "/404.png":
			w.Header().Set("Content-Type", "image/png")
			w.WriteHeader(404)
		case strings.HasPrefix(r.URL.Path, "/r/"):
			var n int
			fmt.Sscanf(r.URL.Path, "/r/%d", &n)
			next := "/ok.png"
			if n > 1 {
				next = fmt.Sprintf("/r/%d", n-1)
			}
			http.Redirect(w, r, next, http.StatusFound)
		case r.URL.Path == "/to-evil":
			http.Redirect(w, r, "http://evil.test:"+strings.Split(s.Listener.Addr().String(), ":")[1]+"/ok.png", http.StatusFound)
		case r.URL.Path == "/to-localhost":
			http.Redirect(w, r, "http://localhost/ok.png", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

// imgEnv resolves good.test to 127.0.0.1 (allowed for the test) and evil.test to 127.0.0.2 (blocked).
func imgEnv(t *testing.T, strict bool) (*env, *imgServer, string) {
	is := newImgServer(t)
	lookup := func(ctx context.Context, host string) ([]netip.Addr, error) {
		switch host {
		case "good.test":
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		case "evil.test":
			return []netip.Addr{netip.MustParseAddr("127.0.0.2")}, nil
		}
		if a, err := netip.ParseAddr(host); err == nil {
			return []netip.Addr{a}, nil
		}
		return nil, fmt.Errorf("no such host %s", host)
	}
	o := Options{imgLookup: lookup}
	if !strict {
		o.imgBlocked = func(a netip.Addr) bool { return a != netip.MustParseAddr("127.0.0.1") && blockedIP(a) }
	}
	e := startEnv(t, baseConfig(t, nil), o, nil)
	port := strings.Split(is.Listener.Addr().String(), ":")[1]
	return e, is, port
}

func (e *env) img(remote string) *http.Response {
	return e.req("GET", "/v1/img?u="+url.QueryEscape(remote), nil, "Referer", "http://app/", "Cookie", "a=b")
}

func TestImageProxyRules(t *testing.T) {
	e, is, port := imgEnv(t, false)
	good := "http://good.test:" + port

	res := e.img(good + "/ok.png")
	body := readAll(t, res)
	if res.StatusCode != 200 || !bytes.Equal(body, png1x1) {
		t.Fatal(res.Status)
	}
	for k, v := range map[string]string{
		"Content-Type":            "image/png",
		"Cache-Control":           "private, max-age=86400",
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "default-src 'none'; sandbox",
	} {
		if res.Header.Get(k) != v {
			t.Errorf("%s = %q", k, res.Header.Get(k))
		}
	}
	if res.Header.Get("Set-Cookie") != "" {
		t.Error("cookie leaked to client")
	}
	h := is.headers[0]
	if h.Get("User-Agent") != imgUserAgent || h.Get("Accept") != "image/*" || h.Get("Cookie") != "" || h.Get("Referer") != "" {
		t.Errorf("upstream headers %v", h)
	}
	// Cached: no second upstream fetch.
	readAll(t, e.img(good+"/ok.png"))
	if is.hits.Load() != 1 {
		t.Fatal("not cached", is.hits.Load())
	}

	for _, bad := range []string{
		good + "/page.html", good + "/vector.svg", good + "/huge.png", good + "/404.png",
		good + "/r/4", // 4 redirects: one too many
		good + "/to-evil", good + "/to-localhost",
		"ftp://good.test/x.png", "file:///etc/passwd", "http://localhost:" + port + "/ok.png",
		"http://u:p@good.test:" + port + "/ok.png", "", "not a url",
	} {
		res := e.img(bad)
		if b := readAll(t, res); res.StatusCode != 404 || len(b) != 0 {
			t.Errorf("%s: %s %q", bad, res.Status, b)
		}
	}
	// Exactly 3 redirects is fine, and the Referer isn't added on redirect.
	is.mu.Lock()
	is.headers = nil
	is.mu.Unlock()
	res = e.img(good + "/r/3")
	if readAll(t, res); res.StatusCode != 200 {
		t.Fatal("3 redirects:", res.Status)
	}
	for _, h := range is.headers {
		if h.Get("Referer") != "" || h.Get("Cookie") != "" {
			t.Errorf("redirect leaked headers: %v", h)
		}
	}
}

func TestImageProxySingleflight(t *testing.T) {
	e, is, port := imgEnv(t, false)
	is.mu.Lock()
	is.gate = make(chan struct{})
	is.mu.Unlock()
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			res := e.img("http://good.test:" + port + "/slow.png")
			if b := readAll(t, res); res.StatusCode != 200 || !bytes.Equal(b, png1x1) {
				t.Error(res.Status)
			}
		})
	}
	waitFor(t, "upstream request", func() bool { return is.hits.Load() >= 1 })
	time.Sleep(100 * time.Millisecond)
	close(is.gate)
	wg.Wait()
	if h := is.hits.Load(); h != 1 {
		t.Fatal("upstream hits", h)
	}
}

func TestImageProxySSRF(t *testing.T) {
	e, is, port := imgEnv(t, true) // default guard: loopback refused
	for _, u := range []string{
		"http://good.test:" + port + "/ok.png", // hostname resolving to 127.0.0.1
		"http://127.0.0.1:" + port + "/ok.png",
		"http://[::ffff:127.0.0.1]:" + port + "/ok.png",
		"http://[::1]:" + port + "/ok.png",
		"http://0.0.0.0:" + port + "/ok.png",
	} {
		if res := e.img(u); res.StatusCode != 404 {
			t.Errorf("%s: %s", u, res.Status)
		}
	}
	if is.hits.Load() != 0 {
		t.Fatal("blocked address was reached")
	}
}

func TestDialControlRefuses(t *testing.T) {
	p := newImageProxy(context.Background(), nil, slog.New(slog.NewTextHandler(io.Discard, nil)),
		func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		}, nil)
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	_, err := p.client.Transport.(*http.Transport).DialContext(context.Background(), "tcp", "rebind.test:"+port)
	if err == nil || !strings.Contains(err.Error(), errBlockedAddr.Error()) {
		t.Fatal("dial not refused:", err)
	}
	// Without the lookup seam, Go's resolver output goes through the same Control check.
	p = newImageProxy(context.Background(), nil, slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil)
	if _, err := p.client.Transport.(*http.Transport).DialContext(context.Background(), "tcp", "localhost:"+port); err == nil {
		t.Fatal("localhost dial not refused")
	}
}

func TestBlockedIP(t *testing.T) {
	blocked := []string{
		"127.0.0.1", "127.255.0.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
		"100.64.0.1", "100.127.255.254", "0.0.0.0", "0.1.2.3", "224.0.0.1", "239.1.1.1", "255.255.255.255", "240.0.0.1",
		"198.18.0.1", "192.0.2.1", "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1",
		"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::7f00:1",
		"2002:7f00:1::1", "2001:db8::1", "2001:0:4136:e378::1",
	}
	allowed := []string{"8.8.8.8", "1.1.1.1", "100.128.0.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "2002:808:808::1"}
	for _, s := range blocked {
		if !blockedIP(netip.MustParseAddr(s)) {
			t.Errorf("%s should be blocked", s)
		}
	}
	for _, s := range allowed {
		if blockedIP(netip.MustParseAddr(s)) {
			t.Errorf("%s should be allowed", s)
		}
	}
}
