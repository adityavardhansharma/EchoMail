package mcpserver

// JSON text exactly as the Node server writes it: JSON.stringify(x, dropNulls). Object key order comes from Convex's
// answer, so values are kept as an ordered tree rather than Go maps.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"
)

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }

type jkind uint8

const (
	jNull jkind = iota
	jBool
	jNum
	jStr
	jArr
	jObj
)

type jmember struct {
	key string
	val *jvalue
}

type jvalue struct {
	kind jkind
	b    bool
	num  float64
	str  string
	arr  []*jvalue
	obj  []jmember
}

func parseOrdered(raw []byte) (*jvalue, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return &jvalue{kind: jNull}, nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	v, err := readValue(dec)
	if err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("trailing data after JSON value")
	}
	return v, nil
}

func readValue(dec *json.Decoder) (*jvalue, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case nil:
		return &jvalue{kind: jNull}, nil
	case bool:
		return &jvalue{kind: jBool, b: t}, nil
	case json.Number:
		f, err := strconv.ParseFloat(string(t), 64)
		if err != nil {
			return nil, err
		}
		return &jvalue{kind: jNum, num: f}, nil
	case string:
		return &jvalue{kind: jStr, str: t}, nil
	case json.Delim:
		if t == '[' {
			v := &jvalue{kind: jArr}
			for dec.More() {
				x, err := readValue(dec)
				if err != nil {
					return nil, err
				}
				v.arr = append(v.arr, x)
			}
			_, err := dec.Token()
			return v, err
		}
		v := &jvalue{kind: jObj}
		for dec.More() {
			kt, err := dec.Token()
			if err != nil {
				return nil, err
			}
			key, _ := kt.(string)
			x, err := readValue(dec)
			if err != nil {
				return nil, err
			}
			v.set(key, x)
		}
		_, err := dec.Token()
		return v, err
	}
	return nil, errors.New("unexpected JSON token")
}

// get returns a member of an object, or nil.
func (v *jvalue) get(key string) *jvalue {
	if v == nil || v.kind != jObj {
		return nil
	}
	for _, m := range v.obj {
		if m.key == key {
			return m.val
		}
	}
	return nil
}

// set replaces a member in place (as JS assignment and JSON.parse do) or appends it.
func (v *jvalue) set(key string, x *jvalue) {
	for i, m := range v.obj {
		if m.key == key {
			v.obj[i].val = x
			return
		}
	}
	v.obj = append(v.obj, jmember{key, x})
}

func (v *jvalue) without(key string) *jvalue {
	out := &jvalue{kind: jObj}
	for _, m := range v.obj {
		if m.key != key {
			out.obj = append(out.obj, m)
		}
	}
	return out
}

func (v *jvalue) truthy() bool {
	if v == nil {
		return false
	}
	switch v.kind {
	case jBool:
		return v.b
	case jNum:
		return v.num != 0 && v.num == v.num
	case jStr:
		return v.str != ""
	case jNull:
		return false
	}
	return true
}

// jsonText is JSON.stringify(v, (_k, x) => x === null ? undefined : x): nulls vanish from objects (arrays keep them).
func jsonText(v *jvalue) string {
	if v == nil || v.kind == jNull {
		return ""
	}
	var b strings.Builder
	writeJSON(&b, v)
	return b.String()
}

// jsonOf parses raw JSON and returns its text as the Node server would.
func jsonOf(raw []byte) string {
	v, err := parseOrdered(raw)
	if err != nil {
		return string(raw)
	}
	return jsonText(v)
}

func writeJSON(b *strings.Builder, v *jvalue) {
	switch v.kind {
	case jNull:
		b.WriteString("null")
	case jBool:
		if v.b {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case jNum:
		if v.num != v.num || v.num > 1.7976931348623157e308 || v.num < -1.7976931348623157e308 {
			b.WriteString("null")
		} else {
			b.WriteString(jsNumber(v.num))
		}
	case jStr:
		writeJSString(b, v.str)
	case jArr:
		b.WriteByte('[')
		for i, x := range v.arr {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSON(b, x)
		}
		b.WriteByte(']')
	case jObj:
		b.WriteByte('{')
		first := true
		for _, m := range v.obj {
			if m.val == nil || m.val.kind == jNull {
				continue
			}
			if !first {
				b.WriteByte(',')
			}
			first = false
			writeJSString(b, m.key)
			b.WriteByte(':')
			writeJSON(b, m.val)
		}
		b.WriteByte('}')
	}
}

// writeJSString quotes like JSON.stringify: only ", \ and control characters are escaped.
func writeJSString(b *strings.Builder, s string) {
	const hex = "0123456789abcdef"
	b.WriteByte('"')
	for i := 0; i < len(s); {
		c := s[i]
		if c >= utf8.RuneSelf {
			r, w := utf8.DecodeRuneInString(s[i:])
			b.WriteRune(r)
			i += w
			continue
		}
		switch c {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if c < 0x20 {
				b.WriteString(`\u00`)
				b.WriteByte(hex[c>>4])
				b.WriteByte(hex[c&0xf])
			} else {
				b.WriteByte(c)
			}
		}
		i++
	}
	b.WriteByte('"')
}
