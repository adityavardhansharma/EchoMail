package mailfiles

// Port of the parsing half of convex/lib/mime.ts (parseEml and helpers) and the address helpers of
// convex/lib/mail.ts. Raw messages stay binary strings (Go strings of raw bytes) until a part's charset
// decodes them, exactly as the TS does; see jsstr.go for the string model.

import (
	"encoding/base64"
	"strings"
	"time"
	"unicode/utf8"
)

// Addr is { name?, address }.
type Addr struct {
	Name    string `json:"name,omitempty"`
	Address string `json:"address"`
}

// Attachment is ParsedAttachment.
type Attachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	ContentID   string `json:"contentId,omitempty"`
	Inline      bool   `json:"inline"`
	Base64      string `json:"base64"`
	Size        int    `json:"size"`
}

// ImportedWire is one parsed message as the renderer receives it (ImportedWire in src/shared/ipc.ts).
type ImportedWire struct {
	MessageID       *string      `json:"messageId"`
	InReplyTo       string       `json:"inReplyTo,omitempty"`
	References      []string     `json:"references"`
	From            *Addr        `json:"from"`
	To              []Addr       `json:"to"`
	Cc              []Addr       `json:"cc"`
	Bcc             []Addr       `json:"bcc"`
	ReplyTo         []Addr       `json:"replyTo"`
	Subject         string       `json:"subject"`
	Date            *int64       `json:"date"`
	Text            string       `json:"text"`
	HTML            *string      `json:"html"`
	Attachments     []Attachment `json:"attachments"`
	Labels          []string     `json:"labels"`
	System          []string     `json:"system"`
	Unread          *bool        `json:"unread,omitempty"`
	Starred         bool         `json:"starred"`
	ListUnsubscribe string       `json:"listUnsubscribe,omitempty"`
	ListID          string       `json:"listId,omitempty"`
}

// ---------------- decoding helpers ----------------

// decodeQPBody is decodeQP(s) on a binary string: soft breaks removed first, then =XX.
func decodeQPBody(s string) string {
	if strings.IndexByte(s, '=') < 0 {
		return s
	}
	var t strings.Builder
	t.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '=' {
			if i+1 < len(s) && s[i+1] == '\n' {
				i++
				continue
			}
			if i+2 < len(s) && s[i+1] == '\r' && s[i+2] == '\n' {
				i += 2
				continue
			}
		}
		t.WriteByte(s[i])
	}
	u := t.String()
	var out strings.Builder
	out.Grow(len(u))
	for i := 0; i < len(u); i++ {
		if u[i] == '=' && i+2 < len(u) {
			a, ok1 := hexVal(u[i+1])
			b, ok2 := hexVal(u[i+2])
			if ok1 && ok2 {
				out.WriteByte(a<<4 | b)
				i += 2
				continue
			}
		}
		out.WriteByte(u[i])
	}
	return out.String()
}

// decodeQPHeader is binaryToBytes(decodeQP(text, true)) for text taken from an encoded word.
func decodeQPHeader(s string) string {
	var out []byte
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '_':
			out = append(out, ' ')
			i++
		case c == '=' && i+2 < len(s):
			a, ok1 := hexVal(s[i+1])
			b, ok2 := hexVal(s[i+2])
			if ok1 && ok2 {
				out = append(out, a<<4|b)
				i += 3
			} else {
				out = append(out, '=')
				i++
			}
		case c < 0x80:
			out = append(out, c)
			i++
		default:
			_, w := utf8.DecodeRuneInString(s[i:])
			out = append(out, jsBinaryToBytes(s[i:i+w])...)
			i += w
		}
	}
	return string(out)
}

func isB64Char(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/' || c == '='
}

// b64Clean keeps only [A-Za-z0-9+/=].
func b64Clean(s string) string {
	clean := true
	for i := 0; i < len(s); i++ {
		if !isB64Char(s[i]) {
			clean = false
			break
		}
	}
	if clean {
		return s
	}
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if isB64Char(s[i]) {
			b = append(b, s[i])
		}
	}
	return string(b)
}

// decodeB64 is decodeB64(): clean, pad to a multiple of 4, then atob (forgiving-base64); "" on failure.
func decodeB64(s string) string {
	c := b64Clean(s)
	if r := len(c) % 4; r != 0 {
		c += strings.Repeat("=", 4-r)
	}
	if len(c)%4 == 0 {
		if strings.HasSuffix(c, "==") {
			c = c[:len(c)-2]
		} else if strings.HasSuffix(c, "=") {
			c = c[:len(c)-1]
		}
	}
	if len(c)%4 == 1 || strings.IndexByte(c, '=') >= 0 {
		return ""
	}
	// atob ignores leftover bits after the last full byte; the non-strict decoder does too.
	out, err := base64.RawStdEncoding.DecodeString(c)
	if err != nil {
		return ""
	}
	return string(out)
}

// encodedWordAt matches /=\?[^?]+\?[bBqQ]\?[^?]*\?=/ at i; returns the end or -1.
func encodedWordAt(s string, i int) int {
	if i+1 >= len(s) || s[i] != '=' || s[i+1] != '?' {
		return -1
	}
	k := strings.IndexByte(s[i+2:], '?')
	if k < 1 {
		return -1
	}
	k += i + 2
	if k+2 >= len(s) || !strings.ContainsRune("bBqQ", rune(s[k+1])) || s[k+2] != '?' {
		return -1
	}
	m := strings.IndexByte(s[k+3:], '?')
	if m < 0 {
		return -1
	}
	m += k + 3
	if m+1 >= len(s) || s[m+1] != '=' {
		return -1
	}
	return m + 2
}

// encodedWordStartAt matches the lookahead /=\?[^?]+\?[bBqQ]\?/ at i.
func encodedWordStartAt(s string, i int) bool {
	if i+1 >= len(s) || s[i] != '=' || s[i+1] != '?' {
		return false
	}
	k := strings.IndexByte(s[i+2:], '?')
	if k < 1 {
		return false
	}
	k += i + 2
	return k+2 < len(s) && strings.ContainsRune("bBqQ", rune(s[k+1])) && s[k+2] == '?'
}

// decodeWords decodes =?cs?B|Q?…?= words in text.
func decodeWords(value string) string {
	if !strings.Contains(value, "=?") {
		return value
	}
	// Pass 1: drop whitespace between adjacent encoded words.
	var p1 strings.Builder
	for i := 0; i < len(value); {
		if end := encodedWordAt(value, i); end >= 0 {
			w := end
			for w < len(value) {
				r, n := utf8.DecodeRuneInString(value[w:])
				if !isJSSpace(r) {
					break
				}
				w += n
			}
			if w > end && encodedWordStartAt(value, w) {
				p1.WriteString(value[i:end])
				i = w
				continue
			}
		}
		p1.WriteByte(value[i])
		i++
	}
	s := p1.String()
	// Pass 2: /=\?([^?*]+)(?:\*[^?]*)?\?([bBqQ])\?([^?]*)\?=/g
	var out strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '=' && i+1 < len(s) && s[i+1] == '?' {
			j := i + 2
			for j < len(s) && s[j] != '?' && s[j] != '*' {
				j++
			}
			cs := s[i+2 : j]
			ok := j > i+2 && j < len(s)
			if ok && s[j] == '*' {
				q := strings.IndexByte(s[j:], '?')
				if q < 0 {
					ok = false
				} else {
					j += q
				}
			}
			if ok && j+2 < len(s) && strings.ContainsRune("bBqQ", rune(s[j+1])) && s[j+2] == '?' {
				enc := s[j+1]
				m := strings.IndexByte(s[j+3:], '?')
				if m >= 0 && j+3+m+1 < len(s) && s[j+3+m+1] == '=' {
					text := s[j+3 : j+3+m]
					var raw string
					if enc == 'b' || enc == 'B' {
						raw = decodeB64(text)
					} else {
						raw = decodeQPHeader(text)
					}
					out.WriteString(decodeCharset(raw, cs))
					i = j + 3 + m + 2
					continue
				}
			}
		}
		out.WriteByte(s[i])
		i++
	}
	return out.String()
}

func hasHighByte(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return true
		}
	}
	return false
}

// headerText: a header value that may hold raw UTF-8 bytes and encoded words.
func headerText(bin string) string {
	raw := bin
	if hasHighByte(bin) {
		raw = decodeCharset(bin, "utf-8")
	}
	return jsTrim(decodeWords(raw))
}

// ---------------- parsing ----------------

type rawHeader struct{ name, value string }

// headEnd finds /\r?\n\r?\n/: start and end of the first blank line, or -1.
func headEnd(bin string) (int, int) {
	for i := 0; i < len(bin); i++ {
		switch bin[i] {
		case '\r':
			if i+2 < len(bin) && bin[i+1] == '\n' {
				if bin[i+2] == '\n' {
					return i, i + 3
				}
				if bin[i+2] == '\r' && i+3 < len(bin) && bin[i+3] == '\n' {
					return i, i + 4
				}
			}
		case '\n':
			if i+1 < len(bin) && bin[i+1] == '\n' {
				return i, i + 2
			}
			if i+2 < len(bin) && bin[i+1] == '\r' && bin[i+2] == '\n' {
				return i, i + 3
			}
		}
	}
	return -1, -1
}

// splitMessage splits head and body and unfolds continuation lines.
func splitMessage(bin string) ([]rawHeader, string) {
	head, body := bin, ""
	if s, e := headEnd(bin); s >= 0 {
		head, body = bin[:s], bin[e:]
	}
	var headers []rawHeader
	for len(head) >= 0 {
		line := head
		nl := strings.IndexByte(head, '\n')
		if nl >= 0 {
			line = head[:nl]
			head = head[nl+1:]
		}
		line = strings.TrimSuffix(line, "\r")
		if len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(headers) > 0 {
			headers[len(headers)-1].value += " " + binTrim(line)
		} else if i := strings.IndexByte(line, ':'); i > 0 {
			headers = append(headers, rawHeader{binLower(binTrim(line[:i])), binTrim(line[i+1:])})
		}
		if nl < 0 {
			break
		}
	}
	return headers, body
}

func first(h []rawHeader, name string) (string, bool) {
	for _, x := range h {
		if x.name == name {
			return x.value, true
		}
	}
	return "", false
}

func all(h []rawHeader, name string) []string {
	var out []string
	for _, x := range h {
		if x.name == name {
			out = append(out, x.value)
		}
	}
	return out
}

type params struct {
	value  string            // binary, lowercased
	params map[string]string // text
}

func (p params) get(k string) (string, bool) {
	v, ok := p.params[k]
	return v, ok
}

// parseParams: `text/html; charset="utf-8"; name*=UTF-8”r%C3%A9sum%C3%A9.pdf` (RFC 2231 aware).
func parseParams(value string, present bool) params {
	out := params{params: map[string]string{}}
	if !present || value == "" {
		return out
	}
	var parts []string
	q := false
	start := 0
	for i := 0; i < len(value); i++ {
		if value[i] == '"' {
			q = !q
		}
		if value[i] == ';' && !q {
			parts = append(parts, value[start:i])
			start = i + 1
		}
	}
	parts = append(parts, value[start:])
	type cont struct {
		base  string
		parts map[uint64]string
	}
	var continued []*cont
	for _, p := range parts[1:] {
		i := strings.IndexByte(p, '=')
		if i < 0 {
			continue
		}
		key := binLower(binTrim(p[:i]))
		val := binTrim(p[i+1:])
		if len(val) >= 2 && val[0] == '"' && val[len(val)-1] == '"' {
			val = val[1 : len(val)-1]
		}
		base, idx, isExt := extKey(key)
		if !isExt {
			out.params[key] = decodeWords(latin1(val))
			continue
		}
		text := latin1(val)
		if strings.HasSuffix(key, "*") {
			cs, src := "utf-8", val
			if a := strings.IndexByte(val, '\''); a >= 0 {
				if b := strings.IndexByte(val[a+1:], '\''); b >= 0 {
					rest := val[a+1+b+1:]
					if strings.IndexByte(rest, '\n') < 0 && strings.IndexByte(rest, '\r') < 0 {
						cs, src = latin1(val[:a]), rest
					}
				}
			}
			if cs == "" {
				cs = "utf-8"
			}
			text = decodeCharset(pctDecode(src), cs)
		}
		var c *cont
		for _, x := range continued {
			if x.base == base {
				c = x
			}
		}
		if c == nil {
			c = &cont{base: base, parts: map[uint64]string{}}
			continued = append(continued, c)
		}
		if idx < 1<<32-1 {
			c.parts[idx] = text
		}
	}
	for _, c := range continued {
		keys := make([]uint64, 0, len(c.parts))
		for k := range c.parts {
			keys = append(keys, k)
		}
		sortU64(keys)
		var b strings.Builder
		for _, k := range keys {
			b.WriteString(c.parts[k])
		}
		out.params[c.base] = b.String()
	}
	out.value = binLower(binTrim(parts[0]))
	return out
}

func sortU64(a []uint64) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j] < a[j-1]; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

// extKey matches /^([^*]+)\*(\d+)?\*?$/.
func extKey(key string) (base string, idx uint64, ok bool) {
	star := strings.IndexByte(key, '*')
	if star < 1 {
		return "", 0, false
	}
	rest := key[star+1:]
	digits := 0
	for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
		digits++
	}
	tail := rest[digits:]
	if tail != "" && tail != "*" {
		return "", 0, false
	}
	for _, c := range rest[:digits] {
		if idx > 1<<40 {
			break
		}
		idx = idx*10 + uint64(c-'0')
	}
	return key[:star], idx, true
}

func pctDecode(s string) string {
	if strings.IndexByte(s, '%') < 0 {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			x, ok1 := hexVal(s[i+1])
			y, ok2 := hexVal(s[i+2])
			if ok1 && ok2 {
				b.WriteByte(x<<4 | y)
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func decodeBody(body, enc string) string {
	switch strings.TrimFunc(jsLower(latin1(enc)), isJSSpace) {
	case "base64":
		return decodeB64(body)
	case "quoted-printable":
		return decodeQPBody(body)
	}
	return body
}

type walkOut struct {
	text, html  *string
	attachments []Attachment
}

// boundaryMatches finds /(?:^|\r?\n)--boundary(?:--)?[ \t]*(?=\r?\n|$)/g in body; returns [start,end) pairs.
func boundaryMatches(body, b string) [][2]int {
	var out [][2]int
	e := 0
	for from := 0; from <= len(body); {
		k := strings.Index(body[from:], b)
		if k < 0 {
			break
		}
		q := from + k
		from = q + 1
		start := -1
		switch {
		case q >= 2 && q-2 >= e && body[q-2] == '\r' && body[q-1] == '\n':
			start = q - 2
		case q >= 1 && q-1 >= e && body[q-1] == '\n':
			start = q - 1
		case q == 0:
			start = 0
		}
		if start < 0 {
			continue
		}
		j := q + len(b)
		if strings.HasPrefix(body[j:], "--") {
			j += 2
		}
		for j < len(body) && (body[j] == ' ' || body[j] == '\t') {
			j++
		}
		if j < len(body) && body[j] != '\n' && !(body[j] == '\r' && j+1 < len(body) && body[j+1] == '\n') {
			continue
		}
		out = append(out, [2]int{start, j})
		e = j
		from = j
	}
	return out
}

func walk(bin string, out *walkOut, depth int) {
	headers, body := splitMessage(bin)
	ctRaw, ok := first(headers, "content-type")
	if !ok {
		ctRaw, ok = "text/plain; charset=us-ascii", true
	}
	ct := parseParams(ctRaw, ok)
	cdRaw, cdOK := first(headers, "content-disposition")
	cd := parseParams(cdRaw, cdOK)
	enc, _ := first(headers, "content-transfer-encoding")
	if boundary, has := ct.get("boundary"); strings.HasPrefix(ct.value, "multipart/") && has && boundary != "" && depth < 20 {
		bb := []byte("--")
		for _, r := range boundary {
			if r > 0xff {
				return // can never match a binary string: no parts
			}
			bb = append(bb, byte(r))
		}
		ms := boundaryMatches(body, string(bb))
		for k, m := range ms {
			end := len(body)
			if k+1 < len(ms) {
				end = ms[k+1][0]
			}
			p := body[m[1]:end]
			if strings.HasPrefix(p, "\r\n") {
				p = p[2:]
			} else if strings.HasPrefix(p, "\n") {
				p = p[1:]
			}
			if binTrim(p) != "" {
				walk(p, out, depth+1)
			}
		}
		return
	}
	if ct.value == "message/rfc822" && cd.value != "attachment" && depth < 20 {
		raw := decodeBody(body, enc)
		h, _ := splitMessage(raw)
		subj, ok := first(h, "subject")
		if !ok {
			subj = "message"
		}
		name := utf16Slice(headerText(subj), 80)
		if name == "" {
			name = "message"
		}
		out.attachments = append(out.attachments, Attachment{Filename: name + ".eml", ContentType: "message/rfc822", Base64: base64.StdEncoding.EncodeToString([]byte(raw)), Size: len(raw)})
		return
	}
	filename, hasName := cd.get("filename")
	if !hasName {
		filename, hasName = ct.get("name")
	}
	cid := ""
	if c, ok := first(headers, "content-id"); ok {
		c = strings.TrimPrefix(c, "<")
		c = strings.TrimSuffix(c, ">")
		cid = binTrim(c)
	}
	isText := ct.value == "text/plain" || ct.value == "text/html" || ct.value == ""
	isAttachment := cd.value == "attachment" || !isText || (hasName && filename != "" && cd.value != "inline")
	charset, _ := ct.get("charset")
	if !isAttachment && (ct.value == "text/plain" || ct.value == "") && out.text == nil {
		t := decodeCharset(decodeBody(body, enc), charset)
		out.text = &t
		return
	}
	if !isAttachment && ct.value == "text/html" && out.html == nil {
		t := decodeCharset(decodeBody(body, enc), charset)
		out.html = &t
		return
	}
	if !isAttachment {
		if ct.value != "text/html" {
			prev := ""
			if out.text != nil {
				prev = *out.text
			}
			t := prev + "\n\n" + decodeCharset(decodeBody(body, enc), charset)
			out.text = &t
		}
		return
	}
	isB64 := strings.TrimFunc(jsLower(latin1(enc)), isJSSpace) == "base64"
	var b64 string
	var size int
	if isB64 {
		b64 = b64Clean(body)
		size = len(strings.TrimRight(b64, "=")) * 3 / 4
	} else {
		d := decodeBody(body, enc)
		b64 = base64.StdEncoding.EncodeToString([]byte(d))
		size = len(d)
	}
	name := filename
	if name == "" {
		if cid != "" {
			sub := "bin"
			if i := strings.IndexByte(ct.value, '/'); i >= 0 {
				sub = ct.value[i+1:]
				if j := strings.IndexByte(sub, '/'); j >= 0 {
					sub = sub[:j]
				}
			}
			name = latin1(cid) + "." + latin1(sub)
		} else {
			name = "attachment"
		}
	}
	name = utf16Slice(strings.Map(func(r rune) rune {
		if r == '\\' || r == '/' || r == '\r' || r == '\n' {
			return '_'
		}
		return r
	}, name), 255)
	ctype := latin1(ct.value)
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	out.attachments = append(out.attachments, Attachment{Filename: name, ContentType: ctype, ContentID: latin1(cid), Inline: cd.value == "inline" && cid != "", Base64: b64, Size: size})
}

// dateHeader is parseDateHeader(): a trailing "(comment)" is dropped, then Date.parse.
func dateHeader(s string, ok bool, loc *time.Location) *int64 {
	if !ok || s == "" {
		return nil
	}
	s = stripTrailingComment(s)
	t, valid := jsDateParse(s, loc)
	if !valid {
		return nil
	}
	return &t
}

// stripTrailingComment is .replace(/\s+\([^)]*\)\s*$/, "") on a binary string.
func stripTrailingComment(s string) string {
	for i := 0; i < len(s); i++ {
		if !isBinSpace(s[i]) {
			continue
		}
		j := i
		for j < len(s) && isBinSpace(s[j]) {
			j++
		}
		if j < len(s) && s[j] == '(' {
			k := strings.IndexByte(s[j:], ')')
			if k >= 0 && binTrim(s[j+k+1:]) == "" && strings.TrimLeft(s[j+k+1:], " \t\n\v\f\r\xa0") == "" {
				return s[:i]
			}
		}
		i = j - 1
	}
	return s
}

var systemLabels = map[string]bool{"inbox": true, "sent": true, "important": true, "opened": true, "unread": true, "starred": true, "archived": true, "chat": true, "drafts": true, "draft": true, "spam": true, "trash": true, "sent mail": true, "all mail": true}

// parseLabels: folder, read state and labels from X-Gmail-Labels, X-Keywords, X-Folder, Status.
func parseLabels(h []rawHeader) (labels []string, system []string, unread *bool, starred bool) {
	var src []string
	for _, n := range []string{"x-gmail-labels", "x-keywords", "x-folder"} {
		for _, v := range all(h, n) {
			src = append(src, headerText(v))
		}
	}
	raw := strings.Join(src, ",")
	// Split on commas followed by an even number of quotes.
	quotesAfter := make([]int, len(raw)+1)
	for i := len(raw) - 1; i >= 0; i-- {
		quotesAfter[i] = quotesAfter[i+1]
		if raw[i] == '"' {
			quotesAfter[i]++
		}
	}
	var items []string
	start := 0
	for i := 0; i < len(raw); i++ {
		if raw[i] == ',' && quotesAfter[i+1]%2 == 0 {
			items = append(items, raw[start:i])
			start = i + 1
		}
	}
	items = append(items, raw[start:])
	sys := map[string]bool{}
	labels = []string{}
	system = []string{}
	for _, it := range items {
		it = stripQuotesLine(jsTrim(it))
		if it == "" {
			continue
		}
		low := jsLower(it)
		if systemLabels[low] || strings.HasPrefix(low, "category ") {
			if !sys[low] {
				sys[low] = true
				system = append(system, low)
			}
			continue
		}
		dup := false
		for _, l := range labels {
			if jsLower(l) == low {
				dup = true
				break
			}
		}
		if !dup {
			labels = append(labels, utf16Slice(it, 40))
		}
	}
	st, _ := first(h, "status")
	xst, _ := first(h, "x-status")
	status := st + xst
	t, f := true, false
	switch {
	case sys["unread"]:
		unread = &t
	case sys["opened"] || strings.IndexByte(status, 'R') >= 0:
		unread = &f
	case len(sys) > 0:
		unread = &f
	}
	starred = sys["starred"] || strings.IndexByte(xst, 'F') >= 0
	if len(labels) > 20 {
		labels = labels[:20]
	}
	return
}

// parseEml turns one raw message (binary string) into the wire object. loc is the local zone for dates
// written without one (time.Local in production, as V8 uses the machine's zone).
func parseEml(bin string, loc *time.Location) ImportedWire {
	headers, _ := splitMessage(bin)
	var out walkOut
	walk(bin, &out, 0)
	labels, system, unread, starred := parseLabels(headers)
	m := ImportedWire{
		References:  parseMessageIDs(strings.Join(all(headers, "references"), " ")),
		To:          addrList(headers, "to"),
		Cc:          addrList(headers, "cc"),
		Bcc:         addrList(headers, "bcc"),
		ReplyTo:     addrList(headers, "reply-to"),
		HTML:        out.html,
		Attachments: out.attachments,
		Labels:      labels,
		System:      system,
		Unread:      unread,
		Starred:     starred,
	}
	if m.Attachments == nil {
		m.Attachments = []Attachment{}
	}
	if v, ok := first(headers, "message-id"); ok {
		if ids := parseMessageIDs(v); len(ids) > 0 {
			m.MessageID = &ids[0]
		}
	}
	if v, ok := first(headers, "in-reply-to"); ok {
		if ids := parseMessageIDs(v); len(ids) > 0 {
			m.InReplyTo = ids[0]
		}
	}
	if v, ok := first(headers, "from"); ok && v != "" {
		t := headerText(v)
		if a, ok := parseAddress(t); ok {
			m.From = &a
		} else if l := parseAddressList([]string{t}); len(l) > 0 {
			m.From = &l[0]
		}
	}
	subj, _ := first(headers, "subject")
	m.Subject = collapseSpace(headerText(subj))
	d, ok := first(headers, "date")
	m.Date = dateHeader(d, ok, loc)
	if out.text != nil {
		m.Text = strings.ReplaceAll(*out.text, "\r\n", "\n")
	}
	if v, _ := first(headers, "list-unsubscribe"); v != "" {
		m.ListUnsubscribe = latin1(v)
	}
	if v, _ := first(headers, "list-id"); v != "" {
		m.ListID = latin1(v)
	}
	return m
}

func addrList(h []rawHeader, name string) []Addr {
	vs := all(h, name)
	for i, v := range vs {
		vs[i] = headerText(v)
	}
	return parseAddressList(vs)
}

// ---------------- convex/lib/mail.ts ----------------

// parseAddress parses `Name <a@b.c>`, `"Last, First" <a@b.c>` or a bare `a@b.c`.
func parseAddress(input string) (Addr, bool) {
	s := jsTrim(input)
	if s == "" {
		return Addr{}, false
	}
	for k := 0; k < len(s); k++ {
		r, w := utf8.DecodeRuneInString(s[k:])
		if isLineTerm(r) {
			break
		}
		if s[k] != '<' {
			k += w - 1
			continue
		}
		if addr, ok := angleAddr(s[k+1:]); ok {
			name := stripQuotesLine(jsTrim(s[:k]))
			name = jsTrim(strings.ReplaceAll(name, `\"`, `"`))
			return Addr{Name: name, Address: jsLower(addr)}, true
		}
	}
	bare := s
	if len(bare) >= 7 && strings.EqualFold(bare[:7], "mailto:") {
		bare = bare[7:]
	}
	if isBareAddr(bare) {
		return Addr{Address: jsLower(bare)}, true
	}
	return Addr{}, false
}

func isAddrChar(r rune) bool { return r != '<' && r != '>' && !isJSSpace(r) }

func skipSpace(s string) string {
	return strings.TrimLeftFunc(s, isJSSpace)
}

// angleAddr matches /^\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/ on what follows "<".
func angleAddr(rest string) (string, bool) {
	rest = skipSpace(rest)
	n := strings.IndexFunc(rest, func(r rune) bool { return !isAddrChar(r) })
	if n < 0 {
		n = len(rest)
	}
	run := rest[:n]
	at := strings.LastIndexByte(run, '@')
	if at < 1 || at >= len(run)-1 {
		return "", false
	}
	tail := skipSpace(rest[n:])
	if !strings.HasPrefix(tail, ">") || skipSpace(tail[1:]) != "" {
		return "", false
	}
	return run, true
}

// isBareAddr is /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.
func isBareAddr(s string) bool {
	for _, r := range s {
		if isJSSpace(r) || r == '<' || r == '>' {
			return false
		}
	}
	at := strings.IndexByte(s, '@')
	if at < 1 || strings.Count(s, "@") != 1 {
		return false
	}
	dom := s[at+1:]
	for j := 1; j < len(dom)-1; j++ {
		if dom[j] == '.' {
			return true
		}
	}
	return false
}

// parseAddressList splits on commas/semicolons outside quotes and angle brackets, dedupes by address.
func parseAddressList(chunks []string) []Addr {
	var parts []string
	for _, chunk := range chunks {
		var cur strings.Builder
		quoted := false
		angle := 0
		for _, ch := range chunk {
			switch ch {
			case '"':
				quoted = !quoted
			case '<':
				angle++
			case '>':
				angle = max(0, angle-1)
			}
			if (ch == ',' || ch == ';') && !quoted && angle == 0 {
				parts = append(parts, cur.String())
				cur.Reset()
			} else {
				cur.WriteRune(ch)
			}
		}
		parts = append(parts, cur.String())
	}
	seen := map[string]bool{}
	out := []Addr{}
	for _, p := range parts {
		if a, ok := parseAddress(p); ok && !seen[a.Address] {
			seen[a.Address] = true
			out = append(out, a)
		}
	}
	return out
}

// parseMessageIDs finds <…> ids in a binary header value, deduped in order.
func parseMessageIDs(s string) []string {
	out := []string{}
	seen := map[string]bool{}
	for i := 0; i < len(s); i++ {
		if s[i] != '<' {
			continue
		}
		j := i + 1
		for j < len(s) && s[j] != '<' && s[j] != '>' && !isBinSpace(s[j]) {
			j++
		}
		if j > i+1 && j < len(s) && s[j] == '>' {
			id := latin1(s[i : j+1])
			if !seen[id] {
				seen[id] = true
				out = append(out, id)
			}
			i = j
		}
	}
	return out
}

// formatAddress is formatAddress() from mail.ts.
func formatAddress(a Addr) string {
	if a.Name == "" {
		return a.Address
	}
	if strings.ContainsAny(a.Name, "\",;:<>@()[]\\") {
		r := strings.NewReplacer(`"`, `\"`, `\`, `\\`)
		return `"` + r.Replace(a.Name) + `" <` + a.Address + ">"
	}
	return a.Name + " <" + a.Address + ">"
}
