package vault

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
)

// ValidName reports whether s is a valid kv namespace or key: ^[A-Za-z0-9._:-]{1,200}$.
// (A loop rather than a regexp: the bounded repetition makes a large regexp program at init.)
func ValidName(s string) bool {
	if len(s) == 0 || len(s) > 200 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9' || c == '.' || c == '_' || c == ':' || c == '-') {
			return false
		}
	}
	return true
}

// ErrBadName is returned for a namespace or key that fails ValidName.
var ErrBadName = errors.New("vault: invalid name")

// KV is an encrypted key-value store: dir/<hmac(ns)>/<hmac(ns,key)>. Names never appear on disk in the clear.
type KV struct {
	dir, tmp string
	key      *Key
}

// KVEntry describes one key.
type KVEntry struct {
	Key   string `json:"key"`
	Size  int64  `json:"size"`  // value bytes
	MTime int64  `json:"mtime"` // unix milliseconds
}

type kvMeta struct {
	NS    string `json:"ns"`
	Key   string `json:"k"`
	MTime int64  `json:"t"`
}

// OpenKV opens (creating if needed) a KV in dir.
func OpenKV(dir string, key *Key) (*KV, error) {
	kv := &KV{dir: dir, tmp: filepath.Join(dir, "tmp"), key: key}
	if err := os.RemoveAll(kv.tmp); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(kv.tmp, 0o700); err != nil {
		return nil, err
	}
	return kv, nil
}

func (kv *KV) nsDir(ns string) string { return filepath.Join(kv.dir, kv.key.FileName("kvns/"+ns)) }

// kvLabel is the AEAD label of every file in a namespace. The key itself is bound by the authenticated meta
// record (checked against the requested key) and by the HMAC file name, so files can't be swapped.
func kvLabel(ns string) string { return "kv/" + ns }

func (kv *KV) path(ns, key string) string {
	return filepath.Join(kv.nsDir(ns), kv.key.FileName("kv/"+ns+"/"+key))
}

// Put stores the value read from r (at most max bytes, else ErrTooLarge) and returns its size.
func (kv *KV) Put(ns, key string, r io.Reader, max int64, mtime int64) (int64, error) {
	if !ValidName(ns) || !ValidName(key) {
		return 0, ErrBadName
	}
	meta, _ := json.Marshal(kvMeta{NS: ns, Key: key, MTime: mtime})
	f, err := os.CreateTemp(kv.tmp, "*.part")
	if err != nil {
		return 0, err
	}
	tmp := f.Name()
	fail := func(err error) (int64, error) {
		f.Close()
		os.Remove(tmp)
		return 0, err
	}
	w, err := NewWriter(f, kv.key, kvLabel(ns), meta)
	if err != nil {
		return fail(err)
	}
	n, err := io.Copy(w, io.LimitReader(r, max+1))
	if err != nil {
		w.Close()
		return fail(err)
	}
	if n > max {
		w.Close()
		return fail(ErrTooLarge)
	}
	if err := w.Close(); err != nil {
		return fail(err)
	}
	if err := f.Sync(); err != nil {
		return fail(err)
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return 0, err
	}
	if err := os.MkdirAll(kv.nsDir(ns), 0o700); err != nil {
		os.Remove(tmp)
		return 0, err
	}
	if err := os.Rename(tmp, kv.path(ns, key)); err != nil {
		os.Remove(tmp)
		return 0, err
	}
	return n, nil
}

// KVValue is an open value.
type KVValue struct {
	KVEntry
	f *os.File
	r *Reader
}

func (v *KVValue) Read(p []byte) (int, error) { return v.r.Read(p) }

// Close closes the value.
func (v *KVValue) Close() error { v.r.Close(); return v.f.Close() }

func (kv *KV) open(path, ns, key string) (*KVValue, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	vr, err := NewReader(f, kv.key, kvLabel(ns))
	if err != nil {
		f.Close()
		return nil, err
	}
	var m kvMeta
	fi, serr := f.Stat()
	if json.Unmarshal(vr.Meta(), &m) != nil || serr != nil || m.NS != ns || m.Key != key {
		f.Close()
		return nil, ErrCorrupt
	}
	size := vr.PlainSize(fi.Size())
	if size < 0 {
		f.Close()
		return nil, ErrCorrupt
	}
	return &KVValue{KVEntry: KVEntry{Key: key, Size: size, MTime: m.MTime}, f: f, r: vr}, nil
}

// Get opens a value; ErrNotFound when missing.
func (kv *KV) Get(ns, key string) (*KVValue, error) {
	if !ValidName(ns) || !ValidName(key) {
		return nil, ErrBadName
	}
	return kv.open(kv.path(ns, key), ns, key)
}

// Delete removes a key (no error if it doesn't exist).
func (kv *KV) Delete(ns, key string) error {
	if !ValidName(ns) || !ValidName(key) {
		return ErrBadName
	}
	if err := os.Remove(kv.path(ns, key)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// List returns the keys of a namespace, sorted. Only the meta record of each file is read.
func (kv *KV) List(ns string) ([]KVEntry, error) {
	if !ValidName(ns) {
		return nil, ErrBadName
	}
	dir := kv.nsDir(ns)
	des, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []KVEntry{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]KVEntry, 0, len(des))
	for _, de := range des {
		if !de.Type().IsRegular() || !isFileName(de.Name()) {
			continue
		}
		e, err := kv.peek(filepath.Join(dir, de.Name()), ns)
		if err != nil {
			continue // unreadable entries are skipped
		}
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

// peek reads only the meta record of a file and checks it belongs at path.
func (kv *KV) peek(path, ns string) (KVEntry, error) {
	f, err := os.Open(path)
	if err != nil {
		return KVEntry{}, err
	}
	defer f.Close()
	vr, err := NewReader(f, kv.key, kvLabel(ns))
	if err != nil {
		return KVEntry{}, err
	}
	defer vr.Close()
	var m kvMeta
	fi, serr := f.Stat()
	if json.Unmarshal(vr.Meta(), &m) != nil || serr != nil || m.NS != ns || !ValidName(m.Key) || kv.path(ns, m.Key) != path {
		return KVEntry{}, ErrCorrupt
	}
	size := vr.PlainSize(fi.Size())
	if size < 0 {
		return KVEntry{}, ErrCorrupt
	}
	return KVEntry{Key: m.Key, Size: size, MTime: m.MTime}, nil
}

// Clear removes a whole namespace.
func (kv *KV) Clear(ns string) error {
	if !ValidName(ns) {
		return ErrBadName
	}
	return os.RemoveAll(kv.nsDir(ns))
}

// Wipe removes every namespace.
func (kv *KV) Wipe() error {
	des, err := os.ReadDir(kv.dir)
	if err != nil {
		return err
	}
	for _, de := range des {
		if de.IsDir() && isFileName(de.Name()) {
			if err := os.RemoveAll(filepath.Join(kv.dir, de.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

// Stats returns the bytes on disk and number of values across all namespaces.
func (kv *KV) Stats() (bytes int64, count int) {
	des, err := os.ReadDir(kv.dir)
	if err != nil {
		return 0, 0
	}
	for _, de := range des {
		if !de.IsDir() || !isFileName(de.Name()) {
			continue
		}
		files, err := os.ReadDir(filepath.Join(kv.dir, de.Name()))
		if err != nil {
			continue
		}
		for _, f := range files {
			if !f.Type().IsRegular() || !isFileName(f.Name()) {
				continue
			}
			if fi, err := f.Info(); err == nil {
				bytes += fi.Size()
				count++
			}
		}
	}
	return bytes, count
}
