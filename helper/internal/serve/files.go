package serve

import (
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"
)

const maxDragDirs = 50

func (s *server) handleSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID   string `json:"id"`
		Dest string `json:"dest"`
	}
	if err := decodeBody(r, 64<<10, &req); err != nil || !validID(req.ID) {
		WriteError(w, http.StatusBadRequest, "bad request")
		return
	}
	dest := req.Dest
	if dest == "" || !filepath.IsAbs(dest) || filepath.Clean(dest) != dest {
		WriteError(w, http.StatusBadRequest, "dest must be a clean absolute path")
		return
	}
	if fi, err := os.Stat(filepath.Dir(dest)); err != nil || !fi.IsDir() {
		WriteError(w, http.StatusBadRequest, "destination folder does not exist")
		return
	}
	if fi, err := os.Stat(dest); err == nil && fi.IsDir() {
		WriteError(w, http.StatusBadRequest, "dest is a folder")
		return
	}
	b, err := s.openBlob(r.Context(), SessionToken(r), "att", req.ID)
	if err != nil {
		s.blobError(w, r, err)
		return
	}
	defer b.Body.Close()
	n, err := writeAtomic(dest, b.Body, true)
	if err != nil {
		s.log.Warn("save failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "save failed")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "bytes": n})
}

func (s *server) handleDrag(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID       string `json:"id"`
		Filename string `json:"filename"`
	}
	if err := decodeBody(r, 64<<10, &req); err != nil || !validID(req.ID) {
		WriteError(w, http.StatusBadRequest, "bad request")
		return
	}
	b, err := s.openBlob(r.Context(), SessionToken(r), "att", req.ID)
	if err != nil {
		s.blobError(w, r, err)
		return
	}
	defer b.Body.Close()
	path, err := s.drag.write(safeFilename(req.Filename), b.Body)
	if err != nil {
		s.log.Warn("drag write failed", "err", err)
		WriteError(w, http.StatusInternalServerError, "write failed")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]string{"path": path})
}

// writeAtomic streams r to a temp file next to dest and renames it into place.
func writeAtomic(dest string, r io.Reader, sync bool) (int64, error) {
	base := filepath.Base(dest)
	if len(base) > 64 {
		base = base[:64]
	}
	f, err := os.CreateTemp(filepath.Dir(dest), "."+strings.ReplaceAll(base, "*", "_")+".*.part")
	if err != nil {
		return 0, err
	}
	tmp := f.Name()
	fail := func(err error) (int64, error) {
		f.Close()
		os.Remove(tmp)
		return 0, err
	}
	bp := copyPool.Get().(*[]byte)
	n, err := io.CopyBuffer(onlyWriter{f}, r, *bp)
	copyPool.Put(bp)
	if err != nil {
		return fail(err)
	}
	if sync {
		if err := f.Sync(); err != nil {
			return fail(err)
		}
	}
	f.Chmod(0o644)
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return 0, err
	}
	if err := os.Rename(tmp, dest); err != nil {
		os.Remove(tmp)
		return 0, err
	}
	return n, nil
}

// onlyWriter hides *os.File's ReaderFrom so CopyBuffer uses the pooled buffer.
type onlyWriter struct{ io.Writer }

type dragDirs struct {
	root string
	mu   sync.Mutex
	dirs []string
}

// newDragDirs creates root and sweeps anything left from earlier runs.
func newDragDirs(root string) (*dragDirs, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	des, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	for _, de := range des {
		os.RemoveAll(filepath.Join(root, de.Name()))
	}
	return &dragDirs{root: root}, nil
}

func (d *dragDirs) write(name string, r io.Reader) (string, error) {
	rb := make([]byte, 8)
	rand.Read(rb)
	dir := filepath.Join(d.root, hex.EncodeToString(rb))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	path := filepath.Join(dir, name)
	if _, err := writeAtomic(path, r, false); err != nil {
		os.RemoveAll(dir)
		return "", err
	}
	d.mu.Lock()
	d.dirs = append(d.dirs, dir)
	var old []string
	for len(d.dirs) > maxDragDirs {
		old = append(old, d.dirs[0])
		d.dirs = d.dirs[1:]
	}
	d.mu.Unlock()
	for _, o := range old {
		os.RemoveAll(o)
	}
	return path, nil
}

var (
	badNameChars = regexp.MustCompile(`[\x00-\x1f\x7f<>:"|?*]`)
	reservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$`)
)

// safeFilename keeps a downloaded name inside its folder and free of control and reserved characters
// (same rules as src/main/files.ts, plus Windows reserved names and trailing dots/spaces).
func safeFilename(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	name = badNameChars.ReplaceAllString(name, "_")
	name = strings.TrimLeft(name, ".")
	name = strings.TrimSpace(name)
	name = strings.TrimRight(name, ". ")
	if !utf8.ValidString(name) {
		name = strings.ToValidUTF8(name, "_")
	}
	if reservedName.MatchString(name) {
		name = "_" + name
	}
	if name == "" {
		name = "attachment"
	}
	if r := []rune(name); len(r) > 200 {
		name = string(r[:200])
	}
	for len(name) > 240 { // stay under the 255-byte limit for any byte-length filesystem
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return name
}
