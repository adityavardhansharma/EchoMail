package mailfiles

// Import sources: what pickImport/reopenImport keep in src/main/mailFiles.ts. Paths stay on this machine;
// Convex only ever sees the fingerprint, which it uses to dedupe and resume imports, so it must be
// computed exactly as fingerprintOf() does.

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"unicode/utf16"
)

// Source is one picked file (mbox) or set of files (eml), as stored in import-sources.json.
type Source struct {
	Kind        string   `json:"kind"`
	Path        string   `json:"path,omitempty"`
	Paths       []string `json:"paths,omitempty"`
	Size        int64    `json:"size"`
	Name        string   `json:"name"`
	Fingerprint string   `json:"fingerprint"`
}

// ImportSource is what the renderer gets.
type ImportSource struct {
	Handle      string `json:"handle"`
	Name        string `json:"name"`
	Format      string `json:"format"`
	Size        int64  `json:"size"`
	Fingerprint string `json:"fingerprint"`
	Count       *int   `json:"count"`
}

func wireSource(handle string, s *Source) *ImportSource {
	w := &ImportSource{Handle: handle, Name: s.Name, Format: s.Kind, Size: s.Size, Fingerprint: s.Fingerprint}
	if s.Kind == "eml" {
		n := len(s.Paths)
		w.Count = &n
	}
	return w
}

// headHash is sha256 of the first 64 KiB, first 16 hex chars.
func headHash(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	buf := make([]byte, 65536)
	n, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return "", err
	}
	sum := sha256.Sum256(buf[:n])
	return hex.EncodeToString(sum[:])[:16], nil
}

// mtimeMs is Node's Stats.mtimeMs (sec*1e3 + nsec/1e6 in doubles), floored as fingerprintOf does.
func mtimeMs(fi os.FileInfo) int64 {
	t := fi.ModTime()
	sec := t.Unix()
	nsec := int64(t.Nanosecond())
	return int64(math.Floor(float64(sec)*1e3 + float64(nsec)/1e6))
}

// jsLess is the default Array.prototype.sort order: UTF-16 code units.
func jsLess(a, b string) bool {
	ua, ub := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			return ua[i] < ub[i]
		}
	}
	return len(ua) < len(ub)
}

func fingerprintOf(s *Source) (string, error) {
	if s.Kind == "mbox" {
		st, err := os.Stat(s.Path)
		if err != nil {
			return "", err
		}
		h, err := headHash(s.Path)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("mbox:%d:%d:%s", st.Size(), mtimeMs(st), h), nil
	}
	paths := append([]string(nil), s.Paths...)
	sort.SliceStable(paths, func(i, j int) bool { return jsLess(paths[i], paths[j]) })
	h := sha256.New()
	for _, p := range paths {
		st, err := os.Stat(p)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(h, "%s:%d\n", p, st.Size())
	}
	return fmt.Sprintf("eml:%d:%s", len(s.Paths), hex.EncodeToString(h.Sum(nil))[:24]), nil
}

// newSource is pickImport() after the dialog.
func newSource(paths []string) (*Source, error) {
	var emls []string
	for _, p := range paths {
		if strings.HasSuffix(strings.ToLower(p), ".eml") {
			emls = append(emls, p)
		}
	}
	var s *Source
	if len(emls) == len(paths) {
		var size int64
		for _, p := range emls {
			st, err := os.Stat(p)
			if err != nil {
				return nil, err
			}
			size += st.Size()
		}
		name := fmt.Sprintf("%d .eml files", len(emls))
		if len(emls) == 1 {
			name = filepath.Base(emls[0])
		}
		s = &Source{Kind: "eml", Paths: emls, Size: size, Name: name}
	} else {
		if len(paths) > 1 {
			return nil, errors.New("Pick one .mbox file, or any number of .eml files.")
		}
		st, err := os.Stat(paths[0])
		if err != nil {
			return nil, err
		}
		s = &Source{Kind: "mbox", Path: paths[0], Size: st.Size(), Name: filepath.Base(paths[0])}
	}
	fp, err := fingerprintOf(s)
	if err != nil {
		return nil, err
	}
	s.Fingerprint = fp
	return s, nil
}

// sourceStore is the handle -> source map, in insertion order, persisted (last 20) like saveSources().
type sourceStore struct {
	mu     sync.Mutex
	file   string
	loaded bool
	order  []string
	byID   map[string]*Source
}

func newSourceStore(dir string) *sourceStore {
	st := &sourceStore{byID: map[string]*Source{}}
	if dir != "" {
		st.file = filepath.Join(dir, "import-sources.json")
	}
	return st
}

// load is loadSources(): once, while empty.
func (st *sourceStore) load() {
	if st.loaded || len(st.order) > 0 || st.file == "" {
		return
	}
	st.loaded = true
	raw, err := os.ReadFile(st.file)
	if err != nil {
		return
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return
	}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return
		}
		k, _ := t.(string)
		var s Source
		if err := dec.Decode(&s); err != nil {
			return
		}
		st.set(k, &s)
	}
}

func (st *sourceStore) set(k string, s *Source) {
	if _, ok := st.byID[k]; !ok {
		st.order = append(st.order, k)
	}
	st.byID[k] = s
}

// save writes the 20 most recent sources, mode 0600, via a temp file and rename.
func (st *sourceStore) save() error {
	if st.file == "" {
		return nil
	}
	keys := st.order
	if len(keys) > 20 {
		keys = keys[len(keys)-20:]
	}
	var b bytes.Buffer
	b.WriteByte('{')
	for i, k := range keys {
		if i > 0 {
			b.WriteByte(',')
		}
		kj, _ := json.Marshal(k)
		vj, err := json.Marshal(st.byID[k])
		if err != nil {
			return err
		}
		b.Write(kj)
		b.WriteByte(':')
		b.Write(vj)
	}
	b.WriteByte('}')
	if err := os.MkdirAll(filepath.Dir(st.file), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(st.file), ".import-sources-*")
	if err != nil {
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if _, err := tmp.Write(b.Bytes()); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), st.file)
}

func newHandle() string {
	b := make([]byte, 9)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// open is pickImport() minus the dialog.
func (st *sourceStore) open(paths []string) (*ImportSource, error) {
	if len(paths) == 0 {
		return nil, nil
	}
	s, err := newSource(paths)
	if err != nil {
		return nil, err
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	st.load()
	h := newHandle()
	st.set(h, s)
	if err := st.save(); err != nil {
		return nil, err
	}
	return wireSource(h, s), nil
}

// reopen is reopenImport(): the first source with this fingerprint, if its files are still there unchanged.
func (st *sourceStore) reopen(fingerprint string) *ImportSource {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.load()
	for _, h := range st.order {
		s := st.byID[h]
		if s.Fingerprint != fingerprint {
			continue
		}
		paths := s.Paths
		if s.Kind == "mbox" {
			paths = []string{s.Path}
		}
		for _, p := range paths {
			if _, err := os.Stat(p); err != nil {
				return nil
			}
		}
		if fp, err := fingerprintOf(s); err != nil || fp != fingerprint {
			return nil
		}
		return wireSource(h, s)
	}
	return nil
}

func (st *sourceStore) get(handle string) *Source {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.load()
	return st.byID[handle]
}
