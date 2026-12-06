package serve

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"echomail.local/helper/internal/vault"
)

// Blob fetching.
//
// A miss starts a "flight" for that name (identical concurrent requests join it, so storage is fetched once).
// The flight runs on its own goroutine, bound to the server's lifetime and flightTimeout rather than to any
// request: it streams the upstream body into an encrypted temp file and, for the request that started it,
// through a pipe to that client at the same time. Requests that join an existing flight wait for it to end
// and then read the committed cache file.
//
// Client disconnect: if the starting client goes away, the pipe is dropped and the flight keeps filling the
// cache in the background (bounded by flightTimeout and maxBlobBytes); a later request then hits.
// If the blob can't be cached (larger than the cap) and nobody is reading, the flight aborts cleanly
// (temp file removed). Joiners that find nothing in the cache afterwards (blob too large to cache, cache
// wiped, transient failure) fall back to an uncached direct fetch.

const (
	flightTimeout  = 30 * time.Minute
	resolveTimeout = 30 * time.Second
	prefetchBatch  = 8
	maxPrefetchIDs = 1000
	blobActionPath = "blobs:blobUrls"
)

var errAbandoned = errors.New("blob fetch abandoned: no reader and not cacheable")

type blobURL struct {
	URL         string `json:"url"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
}

type flight struct {
	started chan struct{}
	done    chan struct{}
	pw      *io.PipeWriter
	// Set before started is closed.
	ct   string
	size int64
	// Set before done is closed (and before started, if it failed early).
	err error
}

func validKind(k string) bool { return k == "body" || k == "att" }

func (s *server) openCached(name string) *Blob {
	o, err := s.blobs.Open(name)
	if err != nil {
		return nil
	}
	ct := o.Type
	if ct == "" {
		ct = "application/octet-stream"
	}
	return &Blob{Body: o, ContentType: ct, Size: o.Size, Hit: true}
}

func (s *server) openBlob(ctx context.Context, sess, kind, id string) (*Blob, error) {
	if !validKind(kind) || !validID(id) {
		return nil, ErrNotFound
	}
	name := kind + "/" + id
	if b := s.openCached(name); b != nil {
		return b, nil
	}
	if sess == "" {
		return nil, ErrNoSession
	}
	resolve := func(ctx context.Context) (blobURL, error) { return s.resolveOne(ctx, sess, kind, id) }
	f, leader, pr := s.join(name, resolve, true)
	if leader {
		select {
		case <-f.started:
		case <-ctx.Done():
			pr.CloseWithError(ctx.Err())
			return nil, ctx.Err()
		}
		if f.err != nil {
			pr.Close()
			return nil, f.err
		}
		return &Blob{Body: pr, ContentType: f.ct, Size: f.size}, nil
	}
	select {
	case <-f.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if b := s.openCached(name); b != nil {
		return b, nil
	}
	if errors.Is(f.err, ErrNotFound) {
		return nil, f.err
	}
	return s.direct(ctx, sess, kind, id)
}

// join returns the flight for name, starting one if none is running. withSink gives the starter a pipe.
func (s *server) join(name string, resolve func(context.Context) (blobURL, error), withSink bool) (*flight, bool, *io.PipeReader) {
	s.fmu.Lock()
	defer s.fmu.Unlock()
	if f := s.flights[name]; f != nil {
		return f, false, nil
	}
	f := &flight{started: make(chan struct{}), done: make(chan struct{}), size: -1}
	var pr *io.PipeReader
	if withSink {
		pr, f.pw = io.Pipe()
	}
	s.flights[name] = f
	s.bg.Add(1)
	go s.runFlight(name, f, resolve)
	return f, true, pr
}

func (s *server) runFlight(name string, f *flight, resolve func(context.Context) (blobURL, error)) {
	defer s.bg.Done()
	ctx, cancel := context.WithTimeout(s.ctx, flightTimeout)
	defer cancel()
	startedClosed := false
	finish := func(err error) {
		f.err = err
		if !startedClosed {
			close(f.started)
		}
		if f.pw != nil {
			f.pw.CloseWithError(err) // nil → EOF for the reader
		}
		s.fmu.Lock()
		delete(s.flights, name)
		s.fmu.Unlock()
		close(f.done)
	}

	bu, err := resolve(ctx)
	if err != nil {
		finish(err)
		return
	}
	res, err := s.fetchStorage(ctx, bu.URL)
	if err != nil {
		finish(err)
		return
	}
	defer res.Body.Close()
	f.ct = contentType(bu.ContentType, res.Header.Get("Content-Type"))
	f.size = bu.Size
	if f.size <= 0 {
		f.size = res.ContentLength
	}
	if bu.Size == 0 && res.ContentLength == 0 {
		f.size = 0
	}
	close(f.started)
	startedClosed = true

	var p *vault.Pending
	if f.size < 0 || f.size <= s.cfg.MaxBlobBytes {
		if p, err = s.blobs.Create(name, vault.Info{Type: f.ct}); err != nil {
			s.log.Warn("blob cache create failed", "err", err)
			p = nil
		}
	}
	abort := func() {
		if p != nil {
			p.Abort()
			p = nil
		}
	}
	sink := f.pw != nil
	bp := copyPool.Get().(*[]byte)
	defer copyPool.Put(bp)
	buf := *bp
	var n int64
	for {
		m, rerr := res.Body.Read(buf)
		if m > 0 {
			n += int64(m)
			if p != nil {
				if _, err := p.Write(buf[:m]); err != nil {
					abort()
				}
			}
			if sink {
				if _, err := f.pw.Write(buf[:m]); err != nil {
					sink = false // client went away; keep caching if we can
				}
			}
			if p == nil && !sink {
				finish(errAbandoned)
				return
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			abort()
			finish(fmt.Errorf("blob download: %w", rerr))
			return
		}
	}
	if f.size >= 0 && n != f.size {
		abort()
		finish(fmt.Errorf("blob download: got %d bytes, expected %d", n, f.size))
		return
	}
	if p != nil {
		if err := p.Commit(); err != nil && !errors.Is(err, vault.ErrWiped) {
			s.log.Warn("blob cache commit failed", "err", err)
		}
	}
	finish(nil)
}

// direct fetches a blob without caching it.
func (s *server) direct(ctx context.Context, sess, kind, id string) (*Blob, error) {
	bu, err := s.resolveOne(ctx, sess, kind, id)
	if err != nil {
		return nil, err
	}
	res, err := s.fetchStorage(ctx, bu.URL)
	if err != nil {
		return nil, err
	}
	size := bu.Size
	if size <= 0 {
		size = res.ContentLength
	}
	return &Blob{Body: res.Body, ContentType: contentType(bu.ContentType, res.Header.Get("Content-Type")), Size: size}, nil
}

func contentType(fromConvex, fromStorage string) string {
	for _, c := range []string{fromConvex, fromStorage} {
		if c == "" {
			continue
		}
		if mt, params, err := mime.ParseMediaType(c); err == nil {
			return mime.FormatMediaType(mt, params)
		}
	}
	return "application/octet-stream"
}

func (s *server) resolveURLs(ctx context.Context, sess, kind string, ids []string) (map[string]blobURL, error) {
	ctx, cancel := context.WithTimeout(ctx, resolveTimeout)
	defer cancel()
	type item struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	}
	items := make([]item, len(ids))
	for i, id := range ids {
		items[i] = item{kind, id}
	}
	var out struct {
		OK    bool               `json:"ok"`
		URLs  map[string]blobURL `json:"urls"`
		Error string             `json:"error"`
	}
	if err := s.convex.Action(ctx, blobActionPath, map[string]any{"sessionToken": sess, "items": items}, &out); err != nil {
		return nil, fmt.Errorf("blob urls: %w", err)
	}
	if !out.OK {
		msg := out.Error
		if msg == "" {
			msg = "no such blob"
		}
		return nil, fmt.Errorf("%w: %s", ErrNotFound, msg)
	}
	return out.URLs, nil
}

func (s *server) resolveOne(ctx context.Context, sess, kind, id string) (blobURL, error) {
	urls, err := s.resolveURLs(ctx, sess, kind, []string{id})
	if err != nil {
		return blobURL{}, err
	}
	u, ok := urls[id]
	if !ok || u.URL == "" {
		return blobURL{}, fmt.Errorf("%w: no such blob", ErrNotFound)
	}
	return u, nil
}

// checkStorageURL accepts https URLs on the configured storage hosts (any host when none are configured),
// and, only with allowLoopbackStorage (development), http(s) URLs on 127.0.0.1 / localhost / ::1.
func (s *server) checkStorageURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Host == "" {
		return errors.New("bad storage url")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if s.cfg.AllowLoopbackStorage && (u.Scheme == "http" || u.Scheme == "https") {
		if host == "localhost" || host == "127.0.0.1" || host == "::1" {
			return nil
		}
	}
	if u.Scheme != "https" {
		return errors.New("storage url must be https")
	}
	if len(s.cfg.StorageHosts) == 0 {
		return nil
	}
	if hostAllowed(host, s.cfg.StorageHosts) {
		return nil
	}
	return errors.New("storage host not allowed")
}

func hostAllowed(host string, allowed []string) bool {
	if net.ParseIP(host) != nil {
		for _, h := range allowed {
			if host == h {
				return true
			}
		}
		return false
	}
	for _, h := range allowed {
		if host == h || strings.HasSuffix(host, "."+h) {
			return true
		}
	}
	return false
}

func (s *server) fetchStorage(ctx context.Context, raw string) (*http.Response, error) {
	if err := s.checkStorageURL(raw); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, err
	}
	res, err := s.storage.Do(req)
	if err != nil {
		return nil, fmt.Errorf("storage fetch: %w", err)
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("storage fetch: HTTP %d", res.StatusCode)
	}
	return res, nil
}

func (s *server) blobError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		WriteError(w, http.StatusNotFound, strings.TrimPrefix(err.Error(), "not found: "))
	case errors.Is(err, ErrNoSession):
		WriteError(w, http.StatusUnauthorized, "missing session")
	case r.Context().Err() != nil:
		// client went away
	default:
		s.log.Warn("blob fetch failed", "route", r.Pattern, "err", err)
		WriteError(w, http.StatusBadGateway, "fetch failed")
	}
}

func (s *server) handleBlob(w http.ResponseWriter, r *http.Request) {
	b, err := s.openBlob(r.Context(), SessionToken(r), r.PathValue("kind"), r.PathValue("id"))
	if err != nil {
		s.blobError(w, r, err)
		return
	}
	defer b.Body.Close()
	h := w.Header()
	h.Set("Content-Type", b.ContentType)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")
	if b.Hit {
		h.Set("X-Echo-Cache", "hit")
	} else {
		h.Set("X-Echo-Cache", "miss")
	}
	if b.Size >= 0 {
		h.Set("Content-Length", strconv.FormatInt(b.Size, 10))
	}
	streamOut(w, b.Body)
}

func (s *server) handlePrefetch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind string   `json:"kind"`
		IDs  []string `json:"ids"`
	}
	if err := decodeBody(r, 1<<20, &req); err != nil || !validKind(req.Kind) {
		WriteError(w, http.StatusBadRequest, "bad request")
		return
	}
	sess := SessionToken(r)
	if sess == "" {
		WriteError(w, http.StatusUnauthorized, "missing session")
		return
	}
	seen := map[string]bool{}
	ids := make([]string, 0, len(req.IDs))
	for _, id := range req.IDs {
		if validID(id) && !seen[id] && len(ids) < maxPrefetchIDs {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	s.bg.Add(1)
	go s.runPrefetch(sess, req.Kind, ids)
	WriteJSON(w, http.StatusAccepted, map[string]any{"ok": true, "queued": len(ids)})
}

// runPrefetch fetches missing blobs, at most 4 at a time server-wide. URLs are resolved in small batches
// right before use, since they are short-lived.
func (s *server) runPrefetch(sess, kind string, ids []string) {
	defer s.bg.Done()
	for len(ids) > 0 && s.ctx.Err() == nil {
		n := min(prefetchBatch, len(ids))
		var missing []string
		for _, id := range ids[:n] {
			if !s.blobs.Has(kind + "/" + id) {
				missing = append(missing, id)
			}
		}
		ids = ids[n:]
		if len(missing) == 0 {
			continue
		}
		urls, err := s.resolveURLs(s.ctx, sess, kind, missing)
		if err != nil {
			if !errors.Is(err, ErrNotFound) {
				s.log.Warn("prefetch resolve failed", "err", err)
			}
			continue
		}
		var wg sync.WaitGroup
		for _, id := range missing {
			u, ok := urls[id]
			if !ok || u.URL == "" {
				continue
			}
			select {
			case s.prefetch <- struct{}{}:
			case <-s.ctx.Done():
				wg.Wait()
				return
			}
			f, _, _ := s.join(kind+"/"+id, func(context.Context) (blobURL, error) { return u, nil }, false)
			wg.Go(func() {
				<-f.done
				<-s.prefetch
			})
		}
		wg.Wait()
	}
}
