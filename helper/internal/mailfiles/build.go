package mailfiles

// The building half of convex/lib/mime.ts (buildEml, mboxEntry, emlName), streaming: attachment bytes go
// from their reader through a base64 encoder and a 76-column wrapper straight into the archive.

import (
	"encoding/base64"
	"io"
	"strings"
	"unicode"
)

func needsEncoding(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			return true
		}
	}
	return false
}

// encodeWord is RFC 2047 encoding for a header value with non-ASCII text.
func encodeWord(s string) string {
	if !needsEncoding(s) {
		return s
	}
	return "=?UTF-8?B?" + base64.StdEncoding.EncodeToString([]byte(s)) + "?="
}

func encodeAddr(a Addr) string {
	if a.Name != "" && needsEncoding(a.Name) {
		return encodeWord(a.Name) + " <" + a.Address + ">"
	}
	return formatAddress(a)
}

func encodeAddrs(as []Addr) string {
	parts := make([]string, len(as))
	for i, a := range as {
		parts[i] = encodeAddr(a)
	}
	return strings.Join(parts, ", ")
}

// wrapWriter inserts "\r\n" after every 76 bytes and after a final partial line (wrap76 in mime.ts).
type wrapWriter struct {
	w   io.Writer
	col int
}

func (ww *wrapWriter) Write(p []byte) (int, error) {
	n := 0
	for len(p) > 0 {
		k := min(76-ww.col, len(p))
		if _, err := ww.w.Write(p[:k]); err != nil {
			return n, err
		}
		n += k
		p = p[k:]
		ww.col += k
		if ww.col == 76 {
			if _, err := io.WriteString(ww.w, "\r\n"); err != nil {
				return n, err
			}
			ww.col = 0
		}
	}
	return n, nil
}

func (ww *wrapWriter) Close() error {
	if ww.col > 0 {
		ww.col = 0
		_, err := io.WriteString(ww.w, "\r\n")
		return err
	}
	return nil
}

// writeB64 writes wrap76(base64(r)).
func writeB64(w io.Writer, r io.Reader) error {
	ww := &wrapWriter{w: w}
	enc := base64.NewEncoder(base64.StdEncoding, ww)
	if _, err := io.Copy(enc, r); err != nil {
		return err
	}
	if err := enc.Close(); err != nil {
		return err
	}
	return ww.Close()
}

// buildAttachment is one attachment for buildEml: its bytes come from Open (called once, when written).
type buildAttachment struct {
	Filename, ContentType, ContentID string
	Inline                           bool
	Body                             io.Reader
}

// buildMail is BuildMail. ExtraHeaders keeps insertion order.
type buildMail struct {
	From                 Addr
	To, Cc, Bcc, ReplyTo []Addr
	Subject              string
	Date                 int64
	MessageID, InReplyTo string
	References           []string
	Text                 string
	HTML                 *string
	Attachments          []buildAttachment
	ExtraHeaders         [][2]string
}

// writeEml streams buildEml(m, seed) to w.
func writeEml(w io.Writer, m buildMail, seed string) error {
	var h []string
	h = append(h, "From: "+encodeAddr(m.From))
	if len(m.To) > 0 {
		h = append(h, "To: "+encodeAddrs(m.To))
	}
	if len(m.Cc) > 0 {
		h = append(h, "Cc: "+encodeAddrs(m.Cc))
	}
	if len(m.Bcc) > 0 {
		h = append(h, "Bcc: "+encodeAddrs(m.Bcc))
	}
	if len(m.ReplyTo) > 0 {
		h = append(h, "Reply-To: "+encodeAddrs(m.ReplyTo))
	}
	h = append(h, "Subject: "+encodeWord(m.Subject))
	h = append(h, "Date: "+strings.Replace(toUTCString(m.Date), "GMT", "+0000", 1))
	h = append(h, "Message-ID: "+m.MessageID)
	if m.InReplyTo != "" {
		h = append(h, "In-Reply-To: "+m.InReplyTo)
	}
	if len(m.References) > 0 {
		h = append(h, "References: "+strings.Join(m.References, " "))
	}
	for _, kv := range m.ExtraHeaders {
		h = append(h, kv[0]+": "+encodeWord(kv[1]))
	}
	h = append(h, "MIME-Version: 1.0")

	ws := func(s string) error { _, err := io.WriteString(w, s); return err }
	textPart := func() error {
		if err := ws("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"); err != nil {
			return err
		}
		return writeB64(w, strings.NewReader(m.Text))
	}
	hasHTML := m.HTML != nil && *m.HTML != ""
	alt := "alt-" + seed
	body := func() error {
		if !hasHTML {
			return textPart()
		}
		if err := ws("Content-Type: multipart/alternative; boundary=\"" + alt + "\"\r\n\r\n--" + alt + "\r\n"); err != nil {
			return err
		}
		if err := textPart(); err != nil {
			return err
		}
		if err := ws("\r\n--" + alt + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"); err != nil {
			return err
		}
		if err := writeB64(w, strings.NewReader(*m.HTML)); err != nil {
			return err
		}
		return ws("\r\n--" + alt + "--\r\n")
	}
	if err := ws(strings.Join(h, "\r\n") + "\r\n"); err != nil {
		return err
	}
	if len(m.Attachments) == 0 {
		return body()
	}
	mix := "mix-" + seed
	if err := ws("Content-Type: multipart/mixed; boundary=\"" + mix + "\"\r\n\r\n--" + mix + "\r\n"); err != nil {
		return err
	}
	if err := body(); err != nil {
		return err
	}
	for _, a := range m.Attachments {
		name := strings.ReplaceAll(encodeWord(a.Filename), `"`, "'")
		disp := "attachment"
		if a.Inline {
			disp = "inline"
		}
		head := "\r\n--" + mix + "\r\nContent-Type: " + a.ContentType + "; name=\"" + name + "\"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: " + disp + "; filename=\"" + name + "\"\r\n"
		if a.ContentID != "" {
			head += "Content-ID: <" + a.ContentID + ">\r\n"
		}
		if err := ws(head + "\r\n"); err != nil {
			return err
		}
		if err := writeB64(w, a.Body); err != nil {
			return err
		}
	}
	return ws("\r\n--" + mix + "--\r\n")
}

// mboxWriter applies mboxEntry's body transform while streaming: CRLF -> LF, then ">" before every line
// start (after LF or a lone CR) matching />*From /.
type mboxWriter struct {
	w       io.Writer
	cr      bool   // a CR is held back (may be the first half of CRLF)
	lineBuf []byte // bytes at a line start that may still become ">*From "
	atStart bool
	prev    [2]byte // the two bytes before, to spot U+2028/U+2029 (E2 80 A8/A9), also line terminators
	last    byte
	n       int64
}

func newMboxWriter(w io.Writer) *mboxWriter { return &mboxWriter{w: w, atStart: true} }

func (m *mboxWriter) emit(p []byte) error {
	if len(p) == 0 {
		return nil
	}
	m.last = p[len(p)-1]
	m.n += int64(len(p))
	_, err := m.w.Write(p)
	return err
}

// put handles one byte of the CRLF-converted stream.
func (m *mboxWriter) put(c byte, out *[]byte) error {
	if m.atStart || m.lineBuf != nil {
		const pat = "From "
		buf := append(m.lineBuf, c)
		// buf is a candidate while it is >* followed by a prefix of "From ".
		j := 0
		for j < len(buf) && buf[j] == '>' {
			j++
		}
		rest := buf[j:]
		if len(rest) <= len(pat) && pat[:len(rest)] == string(rest) {
			if len(rest) == len(pat) {
				*out = append(*out, '>')
				*out = append(*out, buf...)
				m.lineBuf, m.atStart = nil, false
				return nil
			}
			m.lineBuf, m.atStart = buf, false
			return nil
		}
		// Not a From line: flush what was held, then this byte as ordinary text.
		m.lineBuf, m.atStart = nil, false
		*out = append(*out, buf[:len(buf)-1]...)
	}
	*out = append(*out, c)
	if c == '\n' || c == '\r' || (m.prev == [2]byte{0xe2, 0x80} && (c == 0xa8 || c == 0xa9)) {
		m.atStart = true
	}
	m.prev = [2]byte{m.prev[1], c}
	return nil
}

func (m *mboxWriter) Write(p []byte) (int, error) {
	out := make([]byte, 0, len(p)+8)
	for _, c := range p {
		if m.cr {
			m.cr = false
			if c == '\n' {
				_ = m.put('\n', &out)
				continue
			}
			_ = m.put('\r', &out)
		}
		if c == '\r' {
			m.cr = true
			continue
		}
		_ = m.put(c, &out)
	}
	return len(p), m.emit(out)
}

// Close flushes held bytes and writes the entry's ending: a newline if missing, then a blank line.
func (m *mboxWriter) Close() error {
	var out []byte
	if m.cr {
		m.cr = false
		_ = m.put('\r', &out)
	}
	out = append(out, m.lineBuf...)
	m.lineBuf = nil
	if err := m.emit(out); err != nil {
		return err
	}
	if m.n == 0 || m.last != '\n' {
		if err := m.emit([]byte{'\n'}); err != nil {
			return err
		}
	}
	return m.emit([]byte{'\n'})
}

// mboxFromLine is mboxEntry's separator line, with its newline.
func mboxFromLine(sender string, date int64) string {
	when := toUTCString(date)
	// "Www, DD Mmm YYYY hh:mm:ss GMT" -> "Www Mmm DD hh:mm:ss YYYY" (only for digit years, as the regex)
	if p := strings.Fields(when); len(p) == 6 && strings.HasSuffix(p[0], ",") && p[5] == "GMT" && isDigits(p[1]) && isDigits(p[3]) {
		when = strings.TrimSuffix(p[0], ",") + " " + p[2] + " " + p[1] + " " + p[4] + " " + p[3]
	}
	s := strings.Map(func(r rune) rune {
		if isJSSpace(r) {
			return -1
		}
		return r
	}, sender)
	if s == "" {
		s = "MAILER-DAEMON"
	}
	return "From " + s + " " + when + "\n"
}

func isDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return s != ""
}

// emlName is a filesystem-safe .eml name for an export zip.
func emlName(date int64, subject string, n int) (string, error) {
	day, err := isoDay(date)
	if err != nil {
		return "", err
	}
	kept := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) || r == ' ' || r == '_' || r == '.' || r == '-' {
			return r
		}
		return -1
	}, subject)
	subj := utf16Slice(jsTrim(kept), 60)
	if subj == "" {
		subj = "no subject"
	}
	num := []byte("000000")
	ds := []byte(itoa(n))
	if len(ds) >= 6 {
		num = ds
	} else {
		copy(num[6-len(ds):], ds)
	}
	return day + " " + subj + " " + string(num) + ".eml", nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	if neg {
		return "-" + string(b)
	}
	return string(b)
}

// utf8Lossy is Buffer.toString("utf8"): invalid sequences become U+FFFD, a BOM is kept.
func utf8Lossy(b []byte) string {
	return decodeUTF8(string(b))
}
