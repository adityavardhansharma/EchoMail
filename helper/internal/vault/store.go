package vault

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

var (
	// ErrNotFound means the store has no (valid, unexpired) entry under that name.
	ErrNotFound = errors.New("vault: not found")
	// ErrTooLarge means the content would exceed the store's capacity (or the caller's limit).
	ErrTooLarge = errors.New("vault: too large")
	// ErrWiped means the store was wiped while the entry was being written; it was discarded.
	ErrWiped = errors.New("vault: store wiped during write")
)

// Info is the metadata stored (encrypted) with each entry.
type Info struct {
	Type    string `json:"ct,omitempty"` // content type
	Created int64  `json:"t"`            // unix milliseconds
}

// Store is an encrypted, LRU-evicting cache of immutable entries keyed by name.
//
// Files live in dir under HMAC'd names; the in-memory index (size, last use) is rebuilt from a directory scan
// on open, with the file mtime as last use. When the total exceeds the cap, entries are evicted oldest-use
// first down to 90% of the cap; entries with open readers are never evicted (a wipe defers their deletion
// until the last reader closes).
type Store struct {
	dir, tmp string
	key      *Key
	cap      int64
	maxAge   time.Duration
	now      func() time.Time

	mu      sync.Mutex
	entries map[string]*entry
	total   int64
	gen     uint64
}

type entry struct {
	path     string
	size     int64 // bytes on disk
	lastUse  time.Time
	diskTime time.Time // mtime last written to disk
	readers  int
	doomed   bool
}

// OpenStore opens (creating if needed) a store in dir. maxAge 0 means entries never expire.
func OpenStore(dir string, key *Key, capBytes int64, maxAge time.Duration) (*Store, error) {
	s := &Store{dir: dir, tmp: filepath.Join(dir, "tmp"), key: key, cap: capBytes, maxAge: maxAge, now: time.Now, entries: map[string]*entry{}}
	if err := os.RemoveAll(s.tmp); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(s.tmp, 0o700); err != nil {
		return nil, err
	}
	des, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, de := range des {
		name := de.Name()
		if !de.Type().IsRegular() || !isFileName(name) {
			continue
		}
		fi, err := de.Info()
		if err != nil {
			continue
		}
		s.entries[name] = &entry{path: filepath.Join(dir, name), size: fi.Size(), lastUse: fi.ModTime(), diskTime: fi.ModTime()}
		s.total += fi.Size()
	}
	s.mu.Lock()
	s.evictLocked()
	s.mu.Unlock()
	return s, nil
}

func isFileName(n string) bool {
	if len(n) != 32 {
		return false
	}
	_, err := hex.DecodeString(n)
	return err == nil
}

// SetClock replaces the clock (tests).
func (s *Store) SetClock(now func() time.Time) { s.now = now }

// Stats returns the bytes on disk and the number of entries.
func (s *Store) Stats() (bytes int64, count int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.total, len(s.entries)
}

// Has reports whether name is in the index (without validating it).
func (s *Store) Has(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.entries[s.key.FileName(name)] != nil
}

// Object is an open entry. Read streams decrypted content; Close must be called.
type Object struct {
	Info
	Size int64 // content bytes
	f    *os.File
	r    *Reader
	done func()
}

func (o *Object) Read(p []byte) (int, error) { return o.r.Read(p) }

// Close closes the file and releases the entry.
func (o *Object) Close() error {
	o.r.Close()
	err := o.f.Close()
	if o.done != nil {
		o.done()
		o.done = nil
	}
	return err
}

// Open opens the entry called name. It returns ErrNotFound if missing, expired or corrupt (corrupt and expired
// entries are removed).
func (s *Store) Open(name string) (*Object, error) {
	fn := s.key.FileName(name)
	now := s.now()
	s.mu.Lock()
	e := s.entries[fn]
	if e == nil {
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	f, err := os.Open(e.path)
	if err != nil {
		s.dropLocked(fn, e)
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	e.readers++
	e.lastUse = now
	touch := now.Sub(e.diskTime) > time.Hour
	if touch {
		e.diskTime = now
	}
	path := e.path
	s.mu.Unlock()

	release := func() {
		s.mu.Lock()
		e.readers--
		if e.doomed && e.readers == 0 {
			os.Remove(e.path)
		}
		s.mu.Unlock()
	}
	fail := func() (*Object, error) {
		f.Close()
		release()
		s.mu.Lock()
		if s.entries[fn] == e {
			s.dropLocked(fn, e)
		}
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	vr, err := NewReader(f, s.key, name)
	if err != nil {
		return fail()
	}
	var info Info
	if json.Unmarshal(vr.Meta(), &info) != nil {
		return fail()
	}
	if s.maxAge > 0 && now.Sub(time.UnixMilli(info.Created)) > s.maxAge {
		return fail()
	}
	fi, err := f.Stat()
	if err != nil {
		return fail()
	}
	size := vr.PlainSize(fi.Size())
	if size < 0 {
		return fail()
	}
	if touch {
		os.Chtimes(path, now, now)
	}
	return &Object{Info: info, Size: size, f: f, r: vr, done: release}, nil
}

// dropLocked removes e from the index and deletes its file now, or once its last reader closes.
func (s *Store) dropLocked(fn string, e *entry) {
	if s.entries[fn] == e {
		delete(s.entries, fn)
		s.total -= e.size
	}
	if e.readers == 0 {
		os.Remove(e.path)
		return
	}
	// Move it aside so a new file under the same name isn't deleted with it.
	aside := filepath.Join(s.tmp, randHex(8)+".old")
	if os.Rename(e.path, aside) == nil {
		e.path = aside
	}
	e.doomed = true
}

// Delete removes name if present.
func (s *Store) Delete(name string) {
	fn := s.key.FileName(name)
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.entries[fn]; e != nil {
		s.dropLocked(fn, e)
	}
}

// Wipe removes every entry. Writes in progress are discarded at commit.
func (s *Store) Wipe() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gen++
	for fn, e := range s.entries {
		s.dropLocked(fn, e)
	}
}

func (s *Store) evictLocked() {
	if s.cap <= 0 || s.total <= s.cap {
		return
	}
	target := s.cap / 10 * 9
	type kv struct {
		fn string
		e  *entry
	}
	list := make([]kv, 0, len(s.entries))
	for fn, e := range s.entries {
		if e.readers == 0 {
			list = append(list, kv{fn, e})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].e.lastUse.Before(list[j].e.lastUse) })
	for _, it := range list {
		if s.total <= target {
			break
		}
		s.dropLocked(it.fn, it.e)
	}
}

// Pending is an entry being written. Call Commit or Abort.
type Pending struct {
	s       *Store
	name    string
	f       *os.File
	w       *Writer
	gen     uint64
	written int64
	limit   int64
	done    bool
}

// Create starts writing an entry called name. info.Created is set to now.
func (s *Store) Create(name string, info Info) (*Pending, error) {
	info.Created = s.now().UnixMilli()
	meta, err := json.Marshal(info)
	if err != nil {
		return nil, err
	}
	f, err := os.CreateTemp(s.tmp, "*.part")
	if err != nil {
		return nil, err
	}
	w, err := NewWriter(f, s.key, name, meta)
	if err != nil {
		f.Close()
		os.Remove(f.Name())
		return nil, err
	}
	s.mu.Lock()
	gen := s.gen
	s.mu.Unlock()
	limit := s.cap
	if limit <= 0 {
		limit = 1<<63 - 1
	}
	return &Pending{s: s, name: name, f: f, w: w, gen: gen, limit: limit}, nil
}

// Write appends content. It fails with ErrTooLarge once the content exceeds the store's cap.
func (p *Pending) Write(b []byte) (int, error) {
	if p.done {
		return 0, os.ErrClosed
	}
	if p.written+int64(len(b)) > p.limit {
		return 0, ErrTooLarge
	}
	n, err := p.w.Write(b)
	p.written += int64(n)
	return n, err
}

// Written returns the content bytes written so far.
func (p *Pending) Written() int64 { return p.written }

// Abort discards the entry.
func (p *Pending) Abort() {
	if p.done {
		return
	}
	p.done = true
	p.w.Close()
	p.f.Close()
	os.Remove(p.f.Name())
}

// Commit finishes the file, moves it into place and evicts as needed.
func (p *Pending) Commit() error {
	if p.done {
		return os.ErrClosed
	}
	p.done = true
	tmp := p.f.Name()
	err := p.w.Close()
	if cerr := p.f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	fi, err := os.Stat(tmp)
	if err != nil {
		os.Remove(tmp)
		return err
	}
	s := p.s
	fn := s.key.FileName(p.name)
	final := filepath.Join(s.dir, fn)
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if p.gen != s.gen {
		os.Remove(tmp)
		return ErrWiped
	}
	if s.cap > 0 && fi.Size() > s.cap {
		os.Remove(tmp)
		return ErrTooLarge
	}
	if old := s.entries[fn]; old != nil {
		s.dropLocked(fn, old)
	}
	if err := os.Rename(tmp, final); err != nil {
		os.Remove(tmp)
		return err
	}
	s.entries[fn] = &entry{path: final, size: fi.Size(), lastUse: now, diskTime: fi.ModTime()}
	s.total += fi.Size()
	s.evictLocked()
	return nil
}

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

var _ io.ReadCloser = (*Object)(nil)
