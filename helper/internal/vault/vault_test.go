package vault

import (
	"bytes"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func testKey(t testing.TB) *Key {
	raw := make([]byte, 32)
	rand.Read(raw)
	k, err := NewKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func seal(t testing.TB, k *Key, label string, meta, plain []byte) []byte {
	var buf bytes.Buffer
	w, err := NewWriter(&buf, k, label, meta)
	if err != nil {
		t.Fatal(err)
	}
	// Odd write sizes to exercise buffering.
	for p := plain; len(p) > 0; {
		n := min(len(p), 7777)
		if _, err := w.Write(p[:n]); err != nil {
			t.Fatal(err)
		}
		p = p[n:]
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func open(k *Key, label string, ct []byte) ([]byte, []byte, error) {
	r, err := NewReader(bytes.NewReader(ct), k, label)
	if err != nil {
		return nil, nil, err
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	return r.Meta(), out, err
}

var sizes = []int{0, 1, SegmentSize - 1, SegmentSize, SegmentSize + 1, 2 * SegmentSize, 3*SegmentSize + 17, 5<<20 + 123}

func TestRoundTrip(t *testing.T) {
	k := testKey(t)
	for _, n := range sizes {
		plain := make([]byte, n)
		rand.Read(plain)
		ct := seal(t, k, "lbl", []byte(`{"m":1}`), plain)
		meta, got, err := open(k, "lbl", ct)
		if err != nil {
			t.Fatalf("size %d: %v", n, err)
		}
		if !bytes.Equal(got, plain) || string(meta) != `{"m":1}` {
			t.Fatalf("size %d: mismatch", n)
		}
		r, _ := NewReader(bytes.NewReader(ct), k, "lbl")
		if ps := r.PlainSize(int64(len(ct))); ps != int64(n) {
			t.Fatalf("size %d: PlainSize %d", n, ps)
		}
		if es := EncryptedSize(int64(n)); int64(len(ct))-r.overhead != es {
			t.Fatalf("size %d: EncryptedSize %d vs %d", n, es, int64(len(ct))-r.overhead)
		}
	}
}

func TestTamperAndTruncation(t *testing.T) {
	k := testKey(t)
	plain := make([]byte, 3*SegmentSize+100)
	rand.Read(plain)
	ct := seal(t, k, "lbl", []byte("meta"), plain)
	hdr := HeaderSize + 4 + 4 + tagSize
	seg := SegmentSize + tagSize
	check := func(name string, data []byte, label string, key *Key) {
		t.Helper()
		_, _, err := open(key, label, data)
		if !errors.Is(err, ErrCorrupt) {
			t.Errorf("%s: want ErrCorrupt, got %v", name, err)
		}
	}
	for _, off := range []int{0, 5, HeaderSize + 1, HeaderSize + 6, hdr, hdr + seg + 3, len(ct) - 1} {
		bad := bytes.Clone(ct)
		bad[off] ^= 1
		check("flip", bad, "lbl", k)
	}
	check("drop last segment", ct[:hdr+3*seg], "lbl", k)
	check("drop to first boundary", ct[:hdr+seg], "lbl", k)
	check("cut mid segment", ct[:hdr+seg+100], "lbl", k)
	check("cut meta", ct[:hdr-3], "lbl", k)
	check("append", append(bytes.Clone(ct), 0), "lbl", k)
	swapped := bytes.Clone(ct)
	copy(swapped[hdr:hdr+seg], ct[hdr+seg:hdr+2*seg])
	copy(swapped[hdr+seg:hdr+2*seg], ct[hdr:hdr+seg])
	check("reorder", swapped, "lbl", k)
	check("wrong label", ct, "other", k)
	check("wrong key", ct, "lbl", testKey(t))

	// Exact-multiple stream: removing the empty final segment must fail too.
	ct2 := seal(t, k, "lbl", nil, make([]byte, 2*SegmentSize))
	if len(ct2) != HeaderSize+4+tagSize+2*seg {
		t.Fatalf("unexpected length %d", len(ct2))
	}
	check("exact multiple truncated", ct2[:HeaderSize+4+tagSize+seg], "lbl", k)
}

func TestFileNameStable(t *testing.T) {
	k := testKey(t)
	a, b := k.FileName("att/x"), k.FileName("att/x")
	if a != b || len(a) != 32 || a == k.FileName("att/y") {
		t.Fatal(a, b)
	}
}

func put(t *testing.T, s *Store, name string, n int) {
	t.Helper()
	p, err := s.Create(name, Info{Type: "text/plain"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.Write(bytes.Repeat([]byte{'x'}, n)); err != nil {
		t.Fatal(err)
	}
	if err := p.Commit(); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, s *Store, name string) []byte {
	t.Helper()
	o, err := s.Open(name)
	if err != nil {
		t.Fatalf("open %s: %v", name, err)
	}
	defer o.Close()
	b, err := io.ReadAll(o)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(b)) != o.Size {
		t.Fatalf("size %d vs %d", len(b), o.Size)
	}
	return b
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func TestStoreRoundTripAndReopen(t *testing.T) {
	k, dir := testKey(t), t.TempDir()
	s, err := OpenStore(dir, k, 1<<30, 0)
	if err != nil {
		t.Fatal(err)
	}
	put(t, s, "att/a", 100000)
	if got := read(t, s, "att/a"); len(got) != 100000 {
		t.Fatal(len(got))
	}
	if _, err := s.Open("att/b"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	// No plaintext name on disk.
	des, _ := os.ReadDir(dir)
	for _, de := range des {
		if strings.Contains(de.Name(), "att") {
			t.Fatal("name leaked", de.Name())
		}
	}
	os.WriteFile(filepath.Join(dir, "tmp", "junk.part"), []byte("x"), 0o600)
	s2, err := OpenStore(dir, k, 1<<30, 0)
	if err != nil {
		t.Fatal(err)
	}
	if b, n := s2.Stats(); n != 1 || b <= 100000 {
		t.Fatal(b, n)
	}
	if read(t, s2, "att/a")[0] != 'x' {
		t.Fatal()
	}
	if _, err := os.Stat(filepath.Join(dir, "tmp", "junk.part")); err == nil {
		t.Fatal("tmp not swept")
	}
}

func TestStoreLRUEviction(t *testing.T) {
	k := testKey(t)
	c := &clock{t: time.Unix(1_700_000_000, 0)}
	s, _ := OpenStore(t.TempDir(), k, 10*SegmentSize, 0)
	s.SetClock(c.now)
	for i := range 9 {
		put(t, s, string(rune('a'+i)), SegmentSize-200) // ~1 segment each on disk
		c.add(time.Second)
	}
	read(t, s, "a") // a becomes most recent
	c.add(time.Second)
	held, err := s.Open("b") // b is held open: never evicted
	if err != nil {
		t.Fatal(err)
	}
	put(t, s, "j", 3*SegmentSize) // pushes over cap
	total, _ := s.Stats()
	if total > 10*SegmentSize/10*9 {
		t.Fatalf("total %d above 90%% of cap", total)
	}
	for _, n := range []string{"a", "j"} {
		if !s.Has(n) {
			t.Errorf("%s evicted", n)
		}
	}
	if !s.Has("b") {
		t.Error("open entry b evicted")
	}
	for _, n := range []string{"c", "d", "e"} {
		if s.Has(n) {
			t.Errorf("%s should be evicted (oldest)", n)
		}
	}
	b, _ := io.ReadAll(held)
	held.Close()
	if len(b) != SegmentSize-200 {
		t.Fatal(len(b))
	}
	// An entry larger than the cap is refused.
	p, _ := s.Create("big", Info{})
	if _, err := p.Write(make([]byte, 11*SegmentSize)); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	p.Abort()
}

func TestStoreMaxAge(t *testing.T) {
	c := &clock{t: time.Unix(1_700_000_000, 0)}
	s, _ := OpenStore(t.TempDir(), testKey(t), 1<<20, time.Hour)
	s.SetClock(c.now)
	put(t, s, "i", 10)
	read(t, s, "i")
	c.add(2 * time.Hour)
	if _, err := s.Open("i"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if _, n := s.Stats(); n != 0 {
		t.Fatal("expired entry kept")
	}
}

func TestStoreWipeWithReader(t *testing.T) {
	dir := t.TempDir()
	s, _ := OpenStore(dir, testKey(t), 1<<30, 0)
	put(t, s, "a", 200000)
	o, err := s.Open("a")
	if err != nil {
		t.Fatal(err)
	}
	p, _ := s.Create("c", Info{})
	p.Write([]byte("hi"))
	s.Wipe()
	if err := p.Commit(); !errors.Is(err, ErrWiped) {
		t.Fatal("commit after wipe:", err)
	}
	put(t, s, "a", 5) // new content under the same name while old is still open
	b, err := io.ReadAll(o)
	if err != nil || len(b) != 200000 {
		t.Fatal(len(b), err)
	}
	o.Close()
	if got := read(t, s, "a"); len(got) != 5 {
		t.Fatal("new entry damaged by closing old reader", len(got))
	}
	tmp, _ := os.ReadDir(filepath.Join(dir, "tmp"))
	if len(tmp) != 0 {
		t.Fatal("doomed file left behind")
	}
}

func TestStoreCorruptDropped(t *testing.T) {
	dir := t.TempDir()
	k := testKey(t)
	s, _ := OpenStore(dir, k, 1<<30, 0)
	put(t, s, "a", 10)
	path := filepath.Join(dir, k.FileName("a"))
	b, _ := os.ReadFile(path)
	b[len(b)-1] ^= 1
	os.WriteFile(path, b, 0o600)
	o, err := s.Open("a")
	if err == nil { // meta is intact; the content fails on read
		_, err = io.ReadAll(o)
		o.Close()
		if !errors.Is(err, ErrCorrupt) {
			t.Fatal(err)
		}
	}
	// Swapping a file for another name's file is detected.
	put(t, s, "x", 10)
	put(t, s, "y", 10)
	px, py := filepath.Join(dir, k.FileName("x")), filepath.Join(dir, k.FileName("y"))
	bx, _ := os.ReadFile(px)
	os.WriteFile(py, bx, 0o600)
	if _, err := s.Open("y"); !errors.Is(err, ErrNotFound) {
		t.Fatal("swapped file accepted", err)
	}
}

func TestStoreConcurrent(t *testing.T) {
	s, _ := OpenStore(t.TempDir(), testKey(t), 20*SegmentSize, 0)
	var wg sync.WaitGroup
	for i := range 16 {
		wg.Go(func() {
			name := string(rune('a' + i%5))
			for range 10 {
				p, err := s.Create(name, Info{})
				if err != nil {
					t.Error(err)
					return
				}
				p.Write(make([]byte, SegmentSize))
				p.Commit()
				if o, err := s.Open(name); err == nil {
					io.Copy(io.Discard, o)
					o.Close()
				}
			}
		})
	}
	wg.Wait()
}

func TestKV(t *testing.T) {
	k := testKey(t)
	dir := t.TempDir()
	kv, err := OpenKV(dir, k)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"a", "..", "x:y.z-1_2", strings.Repeat("k", 200)} {
		if _, err := kv.Put("ns", key, strings.NewReader("v-"+key), 1<<20, 42); err != nil {
			t.Fatal(key, err)
		}
	}
	v, err := kv.Get("ns", "..")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(v)
	v.Close()
	if string(b) != "v-.." || v.Size != 4 || v.MTime != 42 {
		t.Fatal(string(b), v.KVEntry)
	}
	list, err := kv.List("ns")
	if err != nil || len(list) != 4 || list[0].Key != ".." || list[1].Key != "a" || list[1].Size != 3 {
		t.Fatal(list, err)
	}
	if l, _ := kv.List("empty"); len(l) != 0 {
		t.Fatal(l)
	}
	// Overwrite, delete, missing.
	kv.Put("ns", "a", strings.NewReader("new"), 1<<20, 43)
	v, _ = kv.Get("ns", "a")
	b, _ = io.ReadAll(v)
	v.Close()
	if string(b) != "new" {
		t.Fatal(string(b))
	}
	if err := kv.Delete("ns", "a"); err != nil {
		t.Fatal(err)
	}
	if err := kv.Delete("ns", "a"); err != nil {
		t.Fatal("delete missing:", err)
	}
	if _, err := kv.Get("ns", "a"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	// Size limit.
	if _, err := kv.Put("ns", "big", bytes.NewReader(make([]byte, 11)), 10, 0); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
	kv.Put("other", "a", strings.NewReader("1"), 10, 0)
	if _, n := kv.Stats(); n != 4 {
		t.Fatal("stats count", n)
	}
	if err := kv.Clear("ns"); err != nil {
		t.Fatal(err)
	}
	if l, _ := kv.List("ns"); len(l) != 0 {
		t.Fatal(l)
	}
	if _, n := kv.Stats(); n != 1 {
		t.Fatal(n)
	}
	kv.Wipe()
	if _, n := kv.Stats(); n != 0 {
		t.Fatal(n)
	}
	// Swapped file within a namespace is rejected.
	kv.Put("ns", "p", strings.NewReader("P"), 10, 0)
	kv.Put("ns", "q", strings.NewReader("Q"), 10, 0)
	bp, _ := os.ReadFile(kv.path("ns", "p"))
	os.WriteFile(kv.path("ns", "q"), bp, 0o600)
	if _, err := kv.Get("ns", "q"); !errors.Is(err, ErrCorrupt) {
		t.Fatal("swap accepted", err)
	}
}

func TestValidName(t *testing.T) {
	good := []string{"a", "A.b:c-d_e", "..", strings.Repeat("z", 200)}
	bad := []string{"", "a/b", `a\b`, "a b", strings.Repeat("z", 201), "é", "a\x00"}
	for _, s := range good {
		if !ValidName(s) {
			t.Error("rejected", s)
		}
	}
	for _, s := range bad {
		if ValidName(s) {
			t.Error("accepted", s)
		}
	}
	kv, _ := OpenKV(t.TempDir(), testKey(t))
	if _, err := kv.Put("a/b", "k", strings.NewReader(""), 1, 0); !errors.Is(err, ErrBadName) {
		t.Fatal(err)
	}
}

func BenchmarkWrite(b *testing.B) {
	k := testKey(b)
	data := make([]byte, 1<<20)
	b.SetBytes(int64(len(data)))
	for b.Loop() {
		w, _ := NewWriter(io.Discard, k, "x", nil)
		w.Write(data)
		w.Close()
	}
}
