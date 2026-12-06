package mailfiles

// readImport from src/main/mailFiles.ts, streaming. The TS reads an 8 MB window (doubling up to 128 MB when
// it holds no complete message), splits it with splitMbox and returns whole messages up to `max` and a
// ~12 MB budget. This reads the file once, one message at a time, and reproduces exactly which messages that
// window logic returns and where the next read starts, so offsets stay interchangeable with the TS version.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"
)

// ImportChunk is the readImport result.
type ImportChunk struct {
	OK         bool           `json:"ok"`
	Messages   []ImportedWire `json:"messages,omitempty"`
	Failed     int            `json:"failed"`
	NextOffset int64          `json:"nextOffset"`
	Done       bool           `json:"done"`
	Error      string         `json:"error,omitempty"`
}

func chunkErr(msg string) ImportChunk { return ImportChunk{Error: msg} }

// MarshalJSON gives { ok: true, messages, failed, nextOffset, done } | { ok: false, error }.
func (c ImportChunk) MarshalJSON() ([]byte, error) {
	if !c.OK {
		return json.Marshal(struct {
			OK    bool   `json:"ok"`
			Error string `json:"error"`
		}{false, c.Error})
	}
	msgs := c.Messages
	if msgs == nil {
		msgs = []ImportedWire{}
	}
	type plain ImportChunk
	p := plain(c)
	p.Messages = msgs
	return marshalNoEscape(struct {
		OK         bool           `json:"ok"`
		Messages   []ImportedWire `json:"messages"`
		Failed     int            `json:"failed"`
		NextOffset int64          `json:"nextOffset"`
		Done       bool           `json:"done"`
	}{true, p.Messages, p.Failed, p.NextOffset, p.Done})
}

func marshalNoEscape(v any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(b.Bytes(), "\n"), nil
}

type limits struct {
	chunk    int64 // first window (8 MiB)
	maxChunk int64 // the window doubles while smaller than this (96 MiB), so the largest read is 128 MiB
	batch    int   // bytes of messages per chunk (12 MiB)
}

var defaultLimits = limits{chunk: 8 << 20, maxChunk: 96 << 20, batch: 12 << 20}

const tooLarge = "A message in this file is larger than 96 MB."

// mboxScanner yields messages from an mbox stream positioned at a line start.
type mboxScanner struct {
	r       *bufio.Reader
	pos     int64 // bytes consumed, relative to the read offset
	pending bool  // a "From " line has been read (its start is at nextAt)
	nextAt  int64
	fromEOL bool // the pending From line ended with "\n"
	eof     bool
}

// readLine returns the next line (with its "\n") and whether it started at a line start.
func (s *mboxScanner) readLine(buf []byte) ([]byte, error) {
	line, err := s.r.ReadSlice('\n')
	buf = append(buf, line...)
	for errors.Is(err, bufio.ErrBufferFull) {
		line, err = s.r.ReadSlice('\n')
		buf = append(buf, line...)
	}
	return buf, err
}

// skipToFrom reads until the next line starting with "From " (consumes that line). False at EOF.
func (s *mboxScanner) skipToFrom() (bool, error) {
	var line []byte
	for {
		start := s.pos
		var err error
		line, err = s.readLine(line[:0])
		s.pos += int64(len(line))
		if bytes.HasPrefix(line, []byte("From ")) {
			s.pending, s.nextAt, s.fromEOL = true, start, bytes.HasSuffix(line, []byte("\n"))
			return true, nil
		}
		if err == io.EOF {
			s.eof = true
			return false, nil
		}
		if err != nil {
			return false, err
		}
	}
}

// body reads the message after a pending From line into dst, up to the next From line or EOF.
func (s *mboxScanner) body(dst []byte) ([]byte, error) {
	s.pending = false
	if s.eof {
		return dst, nil
	}
	for {
		start := s.pos
		n := len(dst)
		var err error
		dst, err = s.readLine(dst)
		s.pos += int64(len(dst) - n)
		if bytes.HasPrefix(dst[n:], []byte("From ")) {
			s.pending, s.nextAt, s.fromEOL = true, start, bytes.HasSuffix(dst[n:], []byte("\n"))
			return dst[:n], nil
		}
		if err == io.EOF {
			s.eof = true
			return dst, nil
		}
		if err != nil {
			return dst, err
		}
	}
}

// finishMessage is .replace(/\r?\n$/, "") then .replace(/^>(>*From )/gm, "$1"), in place.
func finishMessage(b []byte) []byte {
	if n := len(b); n > 0 && b[n-1] == '\n' {
		b = b[:n-1]
		if n := len(b); n > 0 && b[n-1] == '\r' {
			b = b[:n-1]
		}
	}
	if !bytes.Contains(b, []byte("From ")) {
		return b
	}
	w := 0
	for i := 0; i < len(b); i++ {
		if b[i] == '>' && (i == 0 || b[i-1] == '\n' || b[i-1] == '\r') {
			j := i + 1
			for j < len(b) && b[j] == '>' {
				j++
			}
			if bytes.HasPrefix(b[j:], []byte("From ")) {
				continue // drop this '>'
			}
		}
		b[w] = b[i]
		w++
	}
	return b[:w]
}

func parseSafe(raw string, loc *time.Location) (m ImportedWire, ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	return parseEml(raw, loc), true
}

// readMbox is the mbox half of readImport.
func readMbox(path string, offset int64, max int, lim limits, loc *time.Location) (ImportChunk, error) {
	f, err := os.Open(path)
	if err != nil {
		return ImportChunk{}, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return ImportChunk{}, err
	}
	size := st.Size()
	remaining := size - offset
	if remaining <= 0 {
		return ImportChunk{OK: true, Messages: []ImportedWire{}, NextOffset: offset, Done: offset >= size}, nil
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return ImportChunk{}, err
	}
	s := &mboxScanner{r: bufio.NewReaderSize(f, 1<<20)}
	// The largest window the TS would try.
	wmax := lim.chunk
	for wmax < lim.maxChunk {
		wmax *= 2
	}
	windowFor := func(need int64) (int64, bool) { // smallest window holding `need` bytes
		w := lim.chunk
		for w < need && w < lim.maxChunk {
			w *= 2
		}
		return w, w >= need
	}

	found, err := s.skipToFrom()
	if err != nil {
		return ImportChunk{}, err
	}
	if !found {
		// No message at all: fine if the whole rest fits in a window, else the TS gives up.
		if _, ok := windowFor(remaining); !ok {
			return chunkErr(tooLarge), nil
		}
		return ImportChunk{OK: true, Messages: []ImportedWire{}, NextOffset: size, Done: true}, nil
	}

	out := ImportChunk{OK: true, Messages: []ImportedWire{}}
	var L int64 = -1 // window length, fixed by the first message
	var bytesTaken int
	used := int64(0)
	var buf []byte
	for k := 0; ; k++ {
		start, eol := s.nextAt, s.fromEOL
		if k > 0 && L >= 0 && L < remaining && start+5 > L {
			break // this message's start is past the window: the TS stops before it
		}
		buf, err = s.body(buf[:0])
		if err != nil {
			return ImportChunk{}, err
		}
		end := remaining
		if s.pending {
			end = s.nextAt
		}
		if L < 0 {
			w, ok := windowFor(min(end+5, remaining))
			if !s.pending {
				w, ok = windowFor(remaining)
			}
			if !ok && w < remaining {
				return chunkErr(tooLarge), nil
			}
			L = min(w, remaining)
		}
		atEOF := L == remaining
		if s.pending && !atEOF && end+5 > L {
			break // ends outside the window
		}
		if !s.pending && !atEOF {
			break
		}
		msg := buf
		if !eol {
			// From line without a newline (only possible at EOF): the TS slices from the window start.
			whole := make([]byte, L)
			if _, err := f.ReadAt(whole, offset); err != nil && err != io.EOF {
				return ImportChunk{}, err
			}
			msg = whole
		}
		msg = finishMessage(msg)
		if k >= max || (k > 0 && bytesTaken+len(msg) > lim.batch) {
			break
		}
		if m, ok := parseSafe(string(msg), loc); ok {
			out.Messages = append(out.Messages, m)
		} else {
			out.Failed++
		}
		bytesTaken += len(msg)
		used = end
		if !s.pending {
			break
		}
	}
	out.NextOffset = offset + used
	out.Done = out.NextOffset >= size
	return out, nil
}

// readEmls is the .eml half of readImport: whole files, up to max and the byte budget.
func readEmls(paths []string, offset int64, max int, lim limits, loc *time.Location) ImportChunk {
	out := ImportChunk{OK: true, Messages: []ImportedWire{}}
	i := offset
	bytesRead := 0
	for i < int64(len(paths)) && len(out.Messages) < max && bytesRead < lim.batch {
		b, err := os.ReadFile(paths[i])
		if err == nil {
			bytesRead += len(b)
			if m, ok := parseSafe(string(b), loc); ok {
				out.Messages = append(out.Messages, m)
			} else {
				out.Failed++
			}
		} else {
			out.Failed++
		}
		i++
	}
	out.NextOffset = i
	out.Done = i >= int64(len(paths))
	return out
}

func readImportSource(s *Source, offset int64, max int, lim limits, loc *time.Location) ImportChunk {
	if s.Kind == "eml" {
		if offset < 0 {
			offset = 0
		}
		return readEmls(s.Paths, offset, max, lim, loc)
	}
	c, err := readMbox(s.Path, offset, max, lim, loc)
	if err != nil {
		return chunkErr(fmt.Sprintf("Reading the file failed: %v", err))
	}
	return c
}
