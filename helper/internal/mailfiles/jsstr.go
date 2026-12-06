package mailfiles

// Helpers that reproduce JavaScript string semantics the TypeScript implementation relies on.
//
// Two kinds of strings flow through the parser, as in convex/lib/mime.ts:
//   - "binary" strings: raw bytes, one JS char per byte (latin1). Kept as Go strings of raw bytes.
//   - text: real Unicode strings (after a charset decode). Kept as UTF-8 Go strings.
// latin1 converts the first kind to the second wherever the TS code lets a binary string reach output.

import (
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

// isJSSpace reports whether r is in JavaScript's \s (WhiteSpace + LineTerminator), also what trim() strips.
func isJSSpace(r rune) bool {
	switch {
	case r <= 0x20:
		return r == ' ' || (r >= 0x09 && r <= 0x0d)
	case r < 0xa0:
		return false
	}
	switch r {
	case 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// isBinSpace is isJSSpace for one char of a binary string.
func isBinSpace(c byte) bool {
	return c == ' ' || (c >= 0x09 && c <= 0x0d) || c == 0xa0
}

// isLineTerm reports JS LineTerminator (what `.` does not match and multiline ^ follows).
func isLineTerm(r rune) bool { return r == '\n' || r == '\r' || r == 0x2028 || r == 0x2029 }

// jsTrim is String.prototype.trim on text.
func jsTrim(s string) string { return strings.TrimFunc(s, isJSSpace) }

// binTrim is String.prototype.trim on a binary string.
func binTrim(s string) string {
	i, j := 0, len(s)
	for i < j && isBinSpace(s[i]) {
		i++
	}
	for j > i && isBinSpace(s[j-1]) {
		j--
	}
	return s[i:j]
}

// latin1 turns a binary string into text: each byte becomes the code point of the same value.
func latin1(s string) string {
	ascii := true
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			ascii = false
			break
		}
	}
	if ascii {
		return s
	}
	var b strings.Builder
	b.Grow(len(s) + len(s)/4)
	for i := 0; i < len(s); i++ {
		b.WriteRune(rune(s[i]))
	}
	return b.String()
}

// binLower is toLowerCase on a binary string (latin1 case mapping: A-Z, À-Ö, Ø-Þ).
func binLower(s string) string {
	need := false
	for i := 0; i < len(s); i++ {
		if lowerByte(s[i]) != s[i] {
			need = true
			break
		}
	}
	if !need {
		return s
	}
	b := []byte(s)
	for i, c := range b {
		b[i] = lowerByte(c)
	}
	return string(b)
}

func lowerByte(c byte) byte {
	if (c >= 'A' && c <= 'Z') || (c >= 0xc0 && c <= 0xde && c != 0xd7) {
		return c + 0x20
	}
	return c
}

// jsLower is toLowerCase on text.
func jsLower(s string) string {
	ascii := true
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			ascii = false
			break
		}
	}
	if ascii {
		return strings.ToLower(s)
	}
	var b strings.Builder
	rs := []rune(s)
	for i, r := range rs {
		switch {
		case r == 0x130:
			b.WriteString("i\u0307")
		case r == 0x3a3:
			// Final_Sigma: after a letter and not before one.
			if i > 0 && unicode.IsLetter(rs[i-1]) && (i+1 >= len(rs) || !unicode.IsLetter(rs[i+1])) {
				b.WriteRune(0x3c2)
			} else {
				b.WriteRune(0x3c3)
			}
		default:
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// utf16Len is String.length.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// utf16Slice is s.slice(0, n). A surrogate pair cut in half becomes U+FFFD (what a lone surrogate turns
// into once the string is encoded as UTF-8 or read back from JSON).
func utf16Slice(s string, n int) string {
	units := 0
	for i, r := range s {
		w := 1
		if r >= 0x10000 {
			w = 2
		}
		if units+w > n {
			if units < n { // half a pair fits
				return s[:i] + "\uFFFD"
			}
			return s[:i]
		}
		units += w
	}
	return s
}

// jsBinaryToBytes is binaryToBytes() applied to text: every UTF-16 code unit & 0xff.
func jsBinaryToBytes(s string) []byte {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); {
		c := s[i]
		if c < 0x80 {
			out = append(out, c)
			i++
			continue
		}
		r, w := utf8.DecodeRuneInString(s[i:])
		i += w
		if r >= 0x10000 {
			a, b := utf16.EncodeRune(r)
			out = append(out, byte(a), byte(b))
		} else {
			out = append(out, byte(r))
		}
	}
	return out
}

// stripQuotesLine is .replace(/^"(.*)"$/, "$1") (no s flag: the inside may not hold a line terminator).
func stripQuotesLine(s string) string {
	if len(s) < 2 || s[0] != '"' || s[len(s)-1] != '"' {
		return s
	}
	inner := s[1 : len(s)-1]
	if strings.ContainsFunc(inner, isLineTerm) {
		return s
	}
	return inner
}

// collapseSpace is .replace(/\s+/g, " ").
func collapseSpace(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	in := false
	for _, r := range s {
		if isJSSpace(r) {
			if !in {
				b.WriteByte(' ')
			}
			in = true
			continue
		}
		in = false
		b.WriteRune(r)
	}
	return b.String()
}

func hexVal(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}
