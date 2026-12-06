package mailfiles

// CJK decoders. The state machines follow the WHATWG Encoding Standard; the tables (and, per byte pair, whether
// an invalid trail byte is read again) come from Electron's ICU, so error handling matches it too.

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/binary"
	"io"
	"strings"
	"sync"
	"unicode/utf8"
)

//go:embed charsets.bin.gz
var charsetData []byte

const (
	fffd         = utf8.RuneError
	cellRestore  = 0xffffffff // error; the trail byte is read again
	cellRestore2 = 0xfffffffe // error; the last two bytes are read again (EUC-JP JIS X 0212)
)

type cjkTable struct {
	l0, l1, t0, t1 byte
	v              []uint32
}

func (t *cjkTable) get(l, tr byte) uint32 {
	if l < t.l0 || l > t.l1 || tr < t.t0 || tr > t.t1 {
		return 0
	}
	return t.v[int(l-t.l0)*(int(t.t1-t.t0)+1)+int(tr-t.t0)]
}

var cjk struct {
	once   sync.Once
	tables map[string]*cjkTable
	gbRuns [][2]uint32 // gb18030 four-byte pointer -> code point, start of each linear run
	pairs  [][2]rune
}

func loadCJK() {
	cjk.once.Do(func() {
		zr, err := gzip.NewReader(bytes.NewReader(charsetData))
		if err != nil {
			panic(err)
		}
		raw, err := io.ReadAll(zr)
		if err != nil {
			panic(err)
		}
		u32 := func(p int) uint32 { return binary.LittleEndian.Uint32(raw[p:]) }
		cjk.tables = map[string]*cjkTable{}
		p := 0
		for raw[p] != 0 {
			n := int(raw[p])
			name := string(raw[p+1 : p+1+n])
			p += 1 + n
			t := &cjkTable{l0: raw[p], l1: raw[p+1], t0: raw[p+2], t1: raw[p+3]}
			p += 4
			t.v = make([]uint32, (int(t.l1-t.l0)+1)*(int(t.t1-t.t0)+1))
			for i := range t.v {
				t.v[i] = u32(p + 4*i)
			}
			p += 4 * len(t.v)
			cjk.tables[name] = t
		}
		p++
		cjk.gbRuns = make([][2]uint32, u32(p))
		p += 4
		for i := range cjk.gbRuns {
			cjk.gbRuns[i] = [2]uint32{u32(p), u32(p + 4)}
			p += 8
		}
		cjk.pairs = make([][2]rune, u32(p))
		p += 4
		for i := range cjk.pairs {
			cjk.pairs[i] = [2]rune{rune(u32(p)), rune(u32(p + 4))}
			p += 8
		}
	})
}

// byteQueue is the decoder input with WHATWG "restore to stream".
type byteQueue struct {
	b    string
	i    int
	back []int
}

func (q *byteQueue) next() int {
	if n := len(q.back); n > 0 {
		c := q.back[n-1]
		q.back = q.back[:n-1]
		return c
	}
	if q.i < len(q.b) {
		q.i++
		return int(q.b[q.i-1])
	}
	return -1
}

// restore pushes bytes back so they are read next, in order.
func (q *byteQueue) restore(cs ...int) {
	for k := len(cs) - 1; k >= 0; k-- {
		q.back = append(q.back, cs[k])
	}
}

// cell writes a table value and reports how many trailing bytes must be read again.
func cell(sb *strings.Builder, v uint32) int {
	switch {
	case v == 0:
		sb.WriteRune(fffd)
	case v == cellRestore:
		sb.WriteRune(fffd)
		return 1
	case v == cellRestore2:
		sb.WriteRune(fffd)
		return 2
	case v >= 0x110000:
		pr := cjk.pairs[v-0x110000]
		sb.WriteRune(pr[0])
		sb.WriteRune(pr[1])
	default:
		sb.WriteRune(rune(v))
	}
	return 0
}

func decodeGB(b string, gb18030 bool) string {
	loadCJK()
	t := cjk.tables["gbk"]
	if gb18030 {
		t = cjk.tables["gb"]
	}
	var sb strings.Builder
	sb.Grow(len(b) * 3 / 2)
	q := &byteQueue{b: b}
	var first, second, third int
	for {
		c := q.next()
		if c < 0 {
			if first|second|third != 0 {
				sb.WriteRune(fffd)
			}
			return sb.String()
		}
		switch {
		case third != 0:
			if c < 0x30 || c > 0x39 {
				q.restore(second, third, c)
				first, second, third = 0, 0, 0
				sb.WriteRune(fffd)
				continue
			}
			ptr := (((first-0x81)*10+second-0x30)*126+third-0x81)*10 + c - 0x30
			first, second, third = 0, 0, 0
			if cp := gbRanges(ptr); cp >= 0 {
				sb.WriteRune(cp)
			} else {
				sb.WriteRune(fffd)
			}
		case second != 0:
			if c >= 0x81 && c <= 0xfe {
				third = c
				continue
			}
			q.restore(second, c)
			first, second = 0, 0
			sb.WriteRune(fffd)
		case first != 0:
			if c >= 0x30 && c <= 0x39 {
				second = c
				continue
			}
			lead := first
			first = 0
			if cell(&sb, t.get(byte(lead), byte(c))) > 0 {
				q.restore(c)
			}
		case c < 0x80:
			sb.WriteByte(byte(c))
		case c == 0x80 || c == 0xff:
			sb.WriteRune(fffd)
		default:
			first = c
		}
	}
}

func gbRanges(ptr int) rune {
	switch {
	case ptr >= 189000 && ptr <= 1237575:
		return rune(0x10000 + ptr - 189000)
	case ptr < 0 || ptr > 39419:
		return -1
	}
	runs := cjk.gbRuns
	lo, hi := 0, len(runs)-1
	for lo < hi {
		mid := (lo + hi + 1) / 2
		if int(runs[mid][0]) <= ptr {
			lo = mid
		} else {
			hi = mid - 1
		}
	}
	r := runs[lo]
	if r[1] == fffd {
		return -1
	}
	return rune(int(r[1]) + ptr - int(r[0]))
}

// leadTrail is the lead/trail machine shared by Big5, EUC-KR and Shift_JIS. single handles a byte outside a
// pair: it writes it and returns false, or returns true when the byte is a lead.
func leadTrail(b string, t *cjkTable, single func(sb *strings.Builder, c byte) bool) string {
	var sb strings.Builder
	sb.Grow(len(b) * 3 / 2)
	lead := -1
	for i := 0; i < len(b); i++ {
		c := b[i]
		if lead >= 0 {
			l := byte(lead)
			lead = -1
			if cell(&sb, t.get(l, c)) > 0 {
				i--
			}
			continue
		}
		if single(&sb, c) {
			lead = int(c)
		}
	}
	if lead >= 0 {
		sb.WriteRune(fffd)
	}
	return sb.String()
}

func asciiOrLead(sb *strings.Builder, c byte) bool {
	switch {
	case c < 0x80:
		sb.WriteByte(c)
	case c >= 0x81 && c <= 0xfe:
		return true
	default:
		sb.WriteRune(fffd)
	}
	return false
}

func decodeBig5(b string) string {
	loadCJK()
	return leadTrail(b, cjk.tables["big5"], asciiOrLead)
}

func decodeEUCKR(b string) string {
	loadCJK()
	return leadTrail(b, cjk.tables["euckr"], asciiOrLead)
}

func decodeSJIS(b string) string {
	loadCJK()
	return leadTrail(b, cjk.tables["sjis"], func(sb *strings.Builder, c byte) bool {
		switch {
		case c <= 0x80:
			sb.WriteRune(rune(c))
		case c >= 0xa1 && c <= 0xdf:
			sb.WriteRune(0xff61 - 0xa1 + rune(c))
		case (c >= 0x81 && c <= 0x9f) || (c >= 0xe0 && c <= 0xfc):
			return true
		default:
			sb.WriteRune(fffd)
		}
		return false
	})
}

func decodeEUCJP(b string) string {
	loadCJK()
	t208, t212 := cjk.tables["eucjp"], cjk.tables["jis0212"]
	var sb strings.Builder
	sb.Grow(len(b) * 3 / 2)
	q := &byteQueue{b: b}
	lead := -1
	jis0212 := false
	for {
		c := q.next()
		if c < 0 {
			if lead >= 0 {
				sb.WriteRune(fffd)
			}
			return sb.String()
		}
		if lead == 0x8f && !jis0212 && c >= 0xa1 && c <= 0xfe {
			jis0212 = true
			lead = c
			continue
		}
		if lead >= 0 {
			l := lead
			lead = -1
			t := t208
			if jis0212 {
				t = t212
			}
			jis0212 = false
			switch cell(&sb, t.get(byte(l), byte(c))) {
			case 1:
				q.restore(c)
			case 2:
				q.restore(l, c)
			}
			continue
		}
		switch {
		case c < 0x80:
			sb.WriteByte(byte(c))
		case c == 0x8e || c == 0x8f || (c >= 0xa1 && c <= 0xfe):
			lead = c
		default:
			sb.WriteRune(fffd)
		}
	}
}

// ISO-2022-JP escape sequences ICU knows (after ESC). >= 0: switches to that state; -1: known but unsupported,
// consumed whole as one error.
const (
	jpASCII = iota
	jpRoman
	jpKatakana
	jpLead
)

var jpEscapes = func() map[string]int {
	m := map[string]int{"$@": jpLead, "$B": jpLead, "(B": jpASCII, "(J": jpRoman, "(H": jpRoman, "(I": jpKatakana, "O": -1}
	for _, s := range []string{"$A", "(@", "(A", "(C", "(D", "(E", "(F", "(G", "(K", "(R", ".A", ".F", "$*H"} {
		m[s] = -1
	}
	for _, c := range "@ABCDEGHIJKLM" {
		m["$("+string(c)] = -1
	}
	for _, c := range "ACEG" {
		m["$)"+string(c)] = -1
	}
	for _, c := range "IJKLM" {
		m["$+"+string(c)] = -1
	}
	return m
}()

// jpEscape matches an escape sequence after ESC. n = bytes consumed after ESC; st as in jpEscapes, or -2 when
// nothing matches (only ESC is consumed) or -3 when the input ends inside a possible sequence.
func jpEscape(rest string) (n, st int) {
	for l := 1; l <= 3; l++ {
		if l > len(rest) {
			if prefixOfEscape(rest) {
				return len(rest), -3
			}
			return 0, -2
		}
		if v, ok := jpEscapes[rest[:l]]; ok {
			return l, v
		}
		if !prefixOfEscape(rest[:l]) {
			return 0, -2
		}
	}
	return 0, -2
}

func prefixOfEscape(p string) bool {
	if p == "" {
		return true
	}
	for k := range jpEscapes {
		if len(k) > len(p) && strings.HasPrefix(k, p) {
			return true
		}
	}
	return false
}

func decodeISO2022JP(b string) string {
	loadCJK()
	t208 := cjk.tables["eucjp"]
	var sb strings.Builder
	state := jpASCII
	lead := -1
	output := false
	for i := 0; i < len(b); i++ {
		c := b[i]
		if c == 0x1b {
			if lead >= 0 {
				lead = -1
				sb.WriteRune(fffd)
			}
			n, st := jpEscape(b[i+1:])
			i += n
			switch {
			case st >= 0:
				state = st
				// Two escapes in a row with nothing between is an error; ICU then starts counting afresh.
				if output {
					sb.WriteRune(fffd)
				}
				output = !output
			case st == -3:
				sb.WriteRune(fffd)
				return sb.String()
			default:
				output = false
				sb.WriteRune(fffd)
			}
			continue
		}
		output = false
		if lead >= 0 {
			// ICU takes any byte as a lead in two-byte mode; a valid trail after an invalid lead is read again.
			l := byte(lead)
			lead = -1
			validL, validT := l >= 0x21 && l <= 0x7e, c >= 0x21 && c <= 0x7e
			if validL && validT {
				if v := t208.get(l+0x80, c+0x80); v != 0 && v < cellRestore2 {
					cell(&sb, v)
					continue
				}
			}
			sb.WriteRune(fffd)
			if !validL && validT {
				i--
			}
			continue
		}
		switch state {
		case jpASCII, jpRoman:
			switch {
			case state == jpRoman && c == 0x5c:
				sb.WriteRune(0xa5)
			case state == jpRoman && c == 0x7e:
				sb.WriteRune(0x203e)
			case c <= 0x7f && c != 0x0e && c != 0x0f:
				sb.WriteByte(c)
			default:
				sb.WriteRune(fffd)
			}
		case jpKatakana, jpLead:
			switch {
			case c == '\n' || c == '\r':
				state = jpASCII
				sb.WriteByte(c)
			case state == jpKatakana && c >= 0x21 && c <= 0x5f:
				sb.WriteRune(0xff61 - 0x21 + rune(c))
			case state == jpLead:
				lead = int(c)
			default:
				sb.WriteRune(fffd)
			}
		}
	}
	if lead >= 0 {
		sb.WriteRune(fffd)
	}
	return sb.String()
}
