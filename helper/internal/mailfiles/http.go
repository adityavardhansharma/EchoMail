// Package mailfiles is local .mbox/.eml import and export for the desktop app, served by echomail-helper.
// It ports src/main/mailFiles.ts and the parse/build half of convex/lib/mime.ts: same wire shapes, same
// parse results, same fingerprints and resume offsets.
package mailfiles

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

// Deps is what the serve package provides.
type Deps struct {
	// OpenBlob streams a stored blob: kind "att" (attachment id) or "body" (message id with its HTML body in
	// storage), usually through the encrypted blob cache. Returns the content type too.
	OpenBlob func(ctx context.Context, session, kind, id string) (io.ReadCloser, string, error)
	// OpenURL fetches a short-lived signed storage link, for export items that carry URLs instead of ids
	// (exportActions.page today). Optional.
	OpenURL func(ctx context.Context, url string) (io.ReadCloser, error)
	// StateDir holds import-sources.json (recent sources, so an import resumes after a restart). Use the
	// Electron userData dir to pick up sources saved by the TS version.
	StateDir string
	Logf     func(string, ...any)
	// Location is the zone for Date headers without one (default time.Local, as V8 uses).
	Location *time.Location
}

// Handler holds the state behind the routes.
type Handler struct {
	d       Deps
	sources *sourceStore
	exports *exports
	lim     limits
	seed    func() string // MIME boundary seed; nil = random (tests pin it)
}

// New returns the handler; Routes mounts it.
func New(d Deps) *Handler {
	if d.Location == nil {
		d.Location = time.Local
	}
	return &Handler{d: d, sources: newSourceStore(d.StateDir), exports: &exports{m: map[string]*exportWriter{}}, lim: defaultLimits}
}

// Routes mounts:
//
//	POST /v1/import/open    {"paths":[…]}                   → ImportSource | null | {"error"}
//	POST /v1/import/reopen  {"fingerprint"}                 → ImportSource | null
//	POST /v1/import/read    {"handle","offset","max"?}      → ImportChunk
//	POST /v1/export/begin   {"path","format":"mbox"|"zip"}  → {"id"}
//	POST /v1/export/item    {"id","item"} or {"id","items"} → {"ok","written","error"?}
//	POST /v1/export/finish  {"id","cancel"?}                → {"ok":true,"path","count"}
//
// Auth is the caller's middleware; X-Echo-Session is passed to Deps.OpenBlob.
func Routes(mux *http.ServeMux, d Deps) *Handler {
	h := New(d)
	mux.HandleFunc("POST /v1/import/open", h.importOpen)
	mux.HandleFunc("POST /v1/import/reopen", h.importReopen)
	mux.HandleFunc("POST /v1/import/read", h.importRead)
	mux.HandleFunc("POST /v1/export/begin", h.exportBegin)
	mux.HandleFunc("POST /v1/export/item", h.exportItem)
	mux.HandleFunc("POST /v1/export/finish", h.exportFinish)
	return h
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(v); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Bad request."})
		return false
	}
	return true
}

func (h *Handler) importOpen(w http.ResponseWriter, r *http.Request) {
	var req struct{ Paths []string }
	if !decode(w, r, &req) {
		return
	}
	src, err := h.sources.open(req.Paths)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}
	if src == nil {
		writeJSON(w, http.StatusOK, nil)
		return
	}
	writeJSON(w, http.StatusOK, src)
}

func (h *Handler) importReopen(w http.ResponseWriter, r *http.Request) {
	var req struct{ Fingerprint string }
	if !decode(w, r, &req) {
		return
	}
	if req.Fingerprint == "" || len(req.Fingerprint) > 200 {
		writeJSON(w, http.StatusOK, nil)
		return
	}
	if src := h.sources.reopen(req.Fingerprint); src != nil {
		writeJSON(w, http.StatusOK, src)
		return
	}
	writeJSON(w, http.StatusOK, nil)
}

func (h *Handler) importRead(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Handle string
		Offset *float64
		Max    *float64
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Handle == "" || len(req.Handle) > 40 || req.Offset == nil || *req.Offset < 0 {
		writeJSON(w, http.StatusOK, chunkErr("Bad request."))
		return
	}
	max := 200
	if req.Max != nil {
		max = int(min(200, *req.Max))
		max = maxInt(1, max)
	}
	s := h.sources.get(req.Handle)
	if s == nil {
		writeJSON(w, http.StatusOK, chunkErr("Pick the file again."))
		return
	}
	writeJSON(w, http.StatusOK, readImportSource(s, int64(*req.Offset), max, h.lim, h.d.Location))
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func (h *Handler) exportBegin(w http.ResponseWriter, r *http.Request) {
	var req struct{ Path, Format string }
	if !decode(w, r, &req) {
		return
	}
	if req.Path == "" {
		writeJSON(w, http.StatusOK, map[string]string{"error": "Bad request."})
		return
	}
	id, err := h.exports.begin(req.Path, req.Format)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": id})
}

type itemResult struct {
	OK      bool   `json:"ok"`
	Written int    `json:"written"`
	Error   string `json:"error,omitempty"`
}

func (h *Handler) exportItem(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string
		Item  *ExportItemWire
		Items []ExportItemWire
	}
	if !decode(w, r, &req) {
		return
	}
	items := req.Items
	if req.Item != nil {
		items = append([]ExportItemWire{*req.Item}, items...)
	}
	ew := h.exports.get(req.ID)
	if ew == nil {
		writeJSON(w, http.StatusOK, itemResult{Error: "The export was closed."})
		return
	}
	o := opener{ctx: r.Context(), d: &h.d, session: r.Header.Get("X-Echo-Session")}
	res := itemResult{OK: true}
	for i := range items {
		seed := ""
		if h.seed != nil {
			seed = h.seed()
		}
		if err := ew.add(&items[i], o, seed); err != nil {
			res.OK, res.Error = false, err.Error()
			break
		}
		res.Written++
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) exportFinish(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID     string
		Cancel bool
	}
	if !decode(w, r, &req) {
		return
	}
	h.exports.mu.Lock()
	ew := h.exports.m[req.ID]
	delete(h.exports.m, req.ID)
	h.exports.mu.Unlock()
	if ew == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false})
		return
	}
	if err := ew.finish(req.Cancel); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "path": ew.path, "error": err.Error()})
		return
	}
	if req.Cancel {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": ew.path, "count": ew.n})
}

// ErrNotFound may be returned by Deps.OpenBlob for a blob Convex doesn't have.
var ErrNotFound = errors.New("not found")
