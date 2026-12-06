// Package vault is EchoMail's encrypted on-disk storage: a streamable chunked AEAD file format,
// an LRU-evicting store built on it, and a small key-value store.
//
// File format (version 1):
//
//	"EMV1" | salt (16) | nonce prefix (7)                      header, 27 bytes
//	metaLen uint32 BE | Seal(meta)                              metadata record (<= 64 KiB + tag)
//	Seal(segment 0) | Seal(segment 1) | ...                     64 KiB plaintext segments (+16 tag each)
//
// Each file gets its own AES-256-GCM key, HKDF-SHA256(master, salt). Nonces are
// prefix(7) | index uint32 BE | flag(1), flag 1 marking the final segment and 2 the metadata record,
// so reordering, truncation (at or inside a segment) and appended data all fail authentication.
// The additional data is header||label: a file only opens under the label (cache name) it was written for,
// so files can't be swapped on disk. The last segment is always final and may be short or empty.
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"sync"
)

const (
	// SegmentSize is the plaintext size of every segment but the last.
	SegmentSize = 64 << 10
	// HeaderSize is the size of the clear file header.
	HeaderSize = 4 + saltSize + prefixSize
	// MaxMeta bounds the metadata record's plaintext.
	MaxMeta = 64 << 10

	tagSize    = 16
	saltSize   = 16
	prefixSize = 7
	magic      = "EMV1"
	metaIndex  = 0xFFFFFFFF
	flagMore   = 0
	flagFinal  = 1
	flagMeta   = 2
)

// ErrCorrupt means the data failed authentication: wrong key or label, tampering, truncation or reordering.
var ErrCorrupt = errors.New("vault: corrupt or tampered data")

var segPool = sync.Pool{New: func() any { b := make([]byte, SegmentSize+tagSize); return &b }}

// Key is the master key plus subkeys derived from it.
type Key struct {
	files [32]byte // HKDF secret for per-file keys
	names [32]byte // HMAC key for file names
}

// NewKey derives a Key from 32 raw bytes.
func NewKey(raw []byte) (*Key, error) {
	if len(raw) != 32 {
		return nil, fmt.Errorf("vault: key must be 32 bytes, got %d", len(raw))
	}
	k := &Key{}
	f, err := hkdf.Key(sha256.New, raw, nil, "echomail vault files v1", 32)
	if err != nil {
		return nil, err
	}
	n, err := hkdf.Key(sha256.New, raw, nil, "echomail vault names v1", 32)
	if err != nil {
		return nil, err
	}
	copy(k.files[:], f)
	copy(k.names[:], n)
	return k, nil
}

// FileName maps a label to an opaque, filesystem-safe name (32 hex chars) that doesn't reveal the label.
func (k *Key) FileName(label string) string {
	m := hmac.New(sha256.New, k.names[:])
	m.Write([]byte(label))
	return hex.EncodeToString(m.Sum(nil)[:16])
}

func (k *Key) aead(salt []byte) (cipher.AEAD, error) {
	fk, err := hkdf.Key(sha256.New, k.files[:], salt, "echomail vault file v1", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(fk)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func nonceFor(dst *[12]byte, prefix []byte, idx uint32, flag byte) []byte {
	copy(dst[:prefixSize], prefix)
	binary.BigEndian.PutUint32(dst[prefixSize:], idx)
	dst[11] = flag
	return dst[:]
}

// Writer encrypts a stream. Close writes the final segment; it does not close the underlying writer.
type Writer struct {
	w      io.Writer
	aead   cipher.AEAD
	aad    []byte
	prefix []byte
	nonce  [12]byte
	buf    *[]byte
	n      int
	idx    uint32
	err    error
}

// NewWriter writes the header and the encrypted meta record to w and returns a Writer for the content.
func NewWriter(w io.Writer, k *Key, label string, meta []byte) (*Writer, error) {
	if len(meta) > MaxMeta {
		return nil, errors.New("vault: metadata too large")
	}
	hdr := make([]byte, HeaderSize, HeaderSize+len(label))
	copy(hdr, magic)
	if _, err := rand.Read(hdr[4:]); err != nil {
		return nil, err
	}
	aead, err := k.aead(hdr[4 : 4+saltSize])
	if err != nil {
		return nil, err
	}
	vw := &Writer{w: w, aead: aead, aad: append(hdr, label...), prefix: hdr[4+saltSize : HeaderSize]}
	rec := make([]byte, 4, 4+len(meta)+tagSize)
	binary.BigEndian.PutUint32(rec, uint32(len(meta)+tagSize))
	rec = aead.Seal(rec, nonceFor(&vw.nonce, vw.prefix, metaIndex, flagMeta), meta, vw.aad)
	if _, err := w.Write(hdr); err != nil {
		return nil, err
	}
	if _, err := w.Write(rec); err != nil {
		return nil, err
	}
	vw.buf = segPool.Get().(*[]byte)
	return vw, nil
}

// Write buffers p, sealing and writing each full segment once more data follows it.
func (w *Writer) Write(p []byte) (int, error) {
	if w.err != nil {
		return 0, w.err
	}
	total := 0
	for len(p) > 0 {
		if w.n == SegmentSize {
			if err := w.flush(flagMore); err != nil {
				return total, err
			}
		}
		c := copy((*w.buf)[w.n:SegmentSize], p)
		w.n += c
		p = p[c:]
		total += c
	}
	return total, nil
}

func (w *Writer) flush(flag byte) error {
	if w.idx == metaIndex {
		w.err = errors.New("vault: stream too long")
		return w.err
	}
	buf := *w.buf
	ct := w.aead.Seal(buf[:0], nonceFor(&w.nonce, w.prefix, w.idx, flag), buf[:w.n], w.aad)
	if _, err := w.w.Write(ct); err != nil {
		w.err = err
		return err
	}
	w.idx++
	w.n = 0
	return nil
}

// Close seals and writes the final segment and releases the buffer.
func (w *Writer) Close() error {
	if w.buf == nil {
		return w.err
	}
	if w.err == nil {
		w.flush(flagFinal)
	}
	segPool.Put(w.buf)
	w.buf = nil
	if w.err == nil {
		w.err = errors.New("vault: writer closed")
		return nil
	}
	return w.err
}

// Reader decrypts a stream written by Writer.
type Reader struct {
	r        io.Reader
	aead     cipher.AEAD
	aad      []byte
	prefix   []byte
	nonce    [12]byte
	meta     []byte
	overhead int64
	buf      *[]byte
	plain    []byte
	idx      uint32
	done     bool
	err      error
	la       [1]byte
	hasLA    bool
}

// NewReader reads and authenticates the header and meta record. Content is read with Read.
func NewReader(r io.Reader, k *Key, label string) (*Reader, error) {
	hdr := make([]byte, HeaderSize, HeaderSize+len(label))
	if _, err := io.ReadFull(r, hdr); err != nil {
		return nil, ErrCorrupt
	}
	if string(hdr[:4]) != magic {
		return nil, ErrCorrupt
	}
	aead, err := k.aead(hdr[4 : 4+saltSize])
	if err != nil {
		return nil, err
	}
	vr := &Reader{r: r, aead: aead, aad: append(hdr, label...), prefix: hdr[4+saltSize : HeaderSize]}
	var lb [4]byte
	if _, err := io.ReadFull(r, lb[:]); err != nil {
		return nil, ErrCorrupt
	}
	n := binary.BigEndian.Uint32(lb[:])
	if n < tagSize || n > MaxMeta+tagSize {
		return nil, ErrCorrupt
	}
	rec := make([]byte, n)
	if _, err := io.ReadFull(r, rec); err != nil {
		return nil, ErrCorrupt
	}
	meta, err := aead.Open(rec[:0], nonceFor(&vr.nonce, vr.prefix, metaIndex, flagMeta), rec, vr.aad)
	if err != nil {
		return nil, ErrCorrupt
	}
	vr.meta = meta
	vr.overhead = int64(HeaderSize) + 4 + int64(n)
	return vr, nil
}

// Meta returns the decrypted metadata.
func (r *Reader) Meta() []byte { return r.meta }

// PlainSize returns the content size for an encrypted file of fileSize bytes, or -1 if that size is impossible.
func (r *Reader) PlainSize(fileSize int64) int64 { return plainSize(fileSize - r.overhead) }

func plainSize(body int64) int64 {
	if body < tagSize {
		return -1
	}
	const seg = SegmentSize + tagSize
	segs := (body + seg - 1) / seg
	last := body - (segs-1)*seg
	if last < tagSize {
		return -1
	}
	return body - segs*tagSize
}

// EncryptedSize returns the size of the segment area for n content bytes.
func EncryptedSize(n int64) int64 {
	segs := n/SegmentSize + 1
	if n > 0 && n%SegmentSize == 0 {
		segs--
	}
	return n + segs*tagSize
}

// Read returns decrypted content. Any authentication failure is reported as ErrCorrupt.
func (r *Reader) Read(p []byte) (int, error) {
	for len(r.plain) == 0 {
		if r.done {
			return 0, io.EOF
		}
		if r.err != nil {
			return 0, r.err
		}
		if r.err = r.next(); r.err != nil {
			r.release()
			return 0, r.err
		}
	}
	n := copy(p, r.plain)
	r.plain = r.plain[n:]
	if len(r.plain) == 0 && r.done {
		r.release()
	}
	return n, nil
}

func (r *Reader) next() error {
	if r.buf == nil {
		r.buf = segPool.Get().(*[]byte)
	}
	buf := *r.buf
	off := 0
	if r.hasLA {
		buf[0] = r.la[0]
		off = 1
		r.hasLA = false
	}
	n, err := io.ReadFull(r.r, buf[off:SegmentSize+tagSize])
	n += off
	final := false
	switch {
	case err == io.EOF || err == io.ErrUnexpectedEOF:
		final = true
	case err != nil:
		return err
	default:
		if _, perr := io.ReadFull(r.r, r.la[:]); perr == io.EOF {
			final = true
		} else if perr != nil {
			return perr
		} else {
			r.hasLA = true
		}
	}
	if n < tagSize || r.idx == metaIndex {
		return ErrCorrupt
	}
	flag := byte(flagMore)
	if final {
		flag = flagFinal
	}
	pt, oerr := r.aead.Open(buf[:0], nonceFor(&r.nonce, r.prefix, r.idx, flag), buf[:n], r.aad)
	if oerr != nil {
		return ErrCorrupt
	}
	r.idx++
	r.plain = pt
	r.done = final
	return nil
}

func (r *Reader) release() {
	if r.buf != nil && len(r.plain) == 0 {
		segPool.Put(r.buf)
		r.buf = nil
	}
}

// Close releases the segment buffer. It does not close the underlying reader.
func (r *Reader) Close() error {
	r.plain = nil
	r.release()
	if !r.done && r.err == nil {
		r.err = errors.New("vault: reader closed")
	}
	return nil
}
