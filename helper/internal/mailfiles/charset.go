package mailfiles

// TextDecoder, as Electron's main process runs it: WHATWG labels and decoders. Single-byte tables and the
// CJK indexes were extracted from Electron's own TextDecoder (testdata/gen/gentables.js), so mappings match it.

import (
	"strings"
	"unicode/utf8"
)

// decodeCharset mirrors decodeCharset() in mime.ts: unknown labels fall back to UTF-8, us-ascii is read as UTF-8.
func decodeCharset(b string, charset string) string {
	cs := charset
	if cs == "" {
		cs = "utf-8"
	}
	cs = jsLower(cs)
	cs = strings.TrimPrefix(cs, `"`)
	cs = strings.TrimSuffix(cs, `"`)
	if cs == "us-ascii" || cs == "ascii" {
		cs = "utf-8"
	}
	return textDecode(b, lookupEncoding(cs))
}

// lookupEncoding is the WHATWG "get an encoding" step (ASCII whitespace trimmed, ASCII case-insensitive).
// Unknown labels and "replacement" (which TextDecoder refuses) give UTF-8, as the TS catch does.
func lookupEncoding(label string) string {
	l := strings.Trim(label, "\t\n\f\r ")
	if enc, ok := encodingLabels[asciiLower(l)]; ok {
		return enc
	}
	return "utf-8"
}

func asciiLower(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 0x20
		}
	}
	return string(b)
}

func textDecode(b string, enc string) string {
	var out string
	switch enc {
	case "utf-8":
		out = decodeUTF8(b)
	case "utf-16le":
		out = decodeUTF16(b, false)
	case "utf-16be":
		out = decodeUTF16(b, true)
	case "gbk", "gb18030":
		out = decodeGB(b, enc == "gb18030")
	case "big5":
		out = decodeBig5(b)
	case "euc-kr":
		out = decodeEUCKR(b)
	case "shift_jis":
		out = decodeSJIS(b)
	case "euc-jp":
		out = decodeEUCJP(b)
	case "iso-2022-jp":
		out = decodeISO2022JP(b)
	default:
		t := singleByteTables[enc]
		if t == nil {
			out = decodeUTF8(b)
			break
		}
		return decodeSingle(b, t)
	}
	if enc == "utf-8" || enc == "utf-16le" || enc == "utf-16be" {
		out = strings.TrimPrefix(out, "\uFEFF")
	}
	return out
}

func decodeSingle(b string, t *[128]rune) string {
	var sb strings.Builder
	sb.Grow(len(b) + len(b)/2)
	for i := 0; i < len(b); i++ {
		c := b[i]
		if c < 0x80 {
			sb.WriteByte(c)
		} else {
			sb.WriteRune(t[c-0x80])
		}
	}
	return sb.String()
}

// decodeUTF8 is the WHATWG UTF-8 decoder: each maximal invalid subpart becomes one U+FFFD.
func decodeUTF8(b string) string {
	if utf8.ValidString(b) {
		return b
	}
	var sb strings.Builder
	sb.Grow(len(b) + 16)
	i := 0
	for i < len(b) {
		c := b[i]
		if c < 0x80 {
			sb.WriteByte(c)
			i++
			continue
		}
		var need int
		var cp rune
		lower, upper := byte(0x80), byte(0xbf)
		switch {
		case c >= 0xc2 && c <= 0xdf:
			need, cp = 1, rune(c&0x1f)
		case c >= 0xe0 && c <= 0xef:
			if c == 0xe0 {
				lower = 0xa0
			} else if c == 0xed {
				upper = 0x9f
			}
			need, cp = 2, rune(c&0xf)
		case c >= 0xf0 && c <= 0xf4:
			if c == 0xf0 {
				lower = 0x90
			} else if c == 0xf4 {
				upper = 0x8f
			}
			need, cp = 3, rune(c&0x7)
		default:
			sb.WriteRune(utf8.RuneError)
			i++
			continue
		}
		j := i + 1
		ok := true
		for k := 0; k < need; k++ {
			if j >= len(b) || b[j] < lower || b[j] > upper {
				ok = false
				break
			}
			cp = cp<<6 | rune(b[j]&0x3f)
			lower, upper = 0x80, 0xbf
			j++
		}
		sb.WriteRune(map[bool]rune{true: cp, false: utf8.RuneError}[ok])
		i = j
	}
	return sb.String()
}

func decodeUTF16(b string, be bool) string {
	var sb strings.Builder
	sb.Grow(len(b))
	var lead rune = -1
	i := 0
	for ; i+1 < len(b); i += 2 {
		var u rune
		if be {
			u = rune(b[i])<<8 | rune(b[i+1])
		} else {
			u = rune(b[i+1])<<8 | rune(b[i])
		}
		if lead >= 0 {
			if u >= 0xdc00 && u <= 0xdfff {
				sb.WriteRune(0x10000 + (lead-0xd800)<<10 + (u - 0xdc00))
				lead = -1
				continue
			}
			sb.WriteRune(utf8.RuneError)
			lead = -1
		}
		switch {
		case u >= 0xd800 && u <= 0xdbff:
			lead = u
		case u >= 0xdc00 && u <= 0xdfff:
			sb.WriteRune(utf8.RuneError)
		default:
			sb.WriteRune(u)
		}
	}
	if lead >= 0 || i < len(b) {
		sb.WriteRune(utf8.RuneError)
	}
	return sb.String()
}
