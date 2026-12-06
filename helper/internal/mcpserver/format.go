package mcpserver

// Compact, agent-friendly text. Anything that came from an email is wrapped as untrusted data.
// String lengths follow JavaScript (UTF-16 code units) so output matches the Node server.

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type row struct {
	ID           string   `json:"id"`
	Subject      string   `json:"subject"`
	From         string   `json:"from"`
	FromName     string   `json:"fromName"`
	Snippet      string   `json:"snippet"`
	Kind         string   `json:"kind"`
	Folder       string   `json:"folder"`
	Unread       bool     `json:"unread"`
	Starred      bool     `json:"starred"`
	Labels       []string `json:"labels"`
	Messages     float64  `json:"messages"`
	Files        float64  `json:"files"`
	At           float64  `json:"at"`
	SnoozedUntil float64  `json:"snoozedUntil"`
	FollowUpAt   float64  `json:"followUpAt"`
	NoReply      bool     `json:"noReply"`
}

// when formats epoch ms as 2026-12-03T09:00Z; 0 is "".
func when(ms float64) string {
	if ms == 0 || math.IsNaN(ms) {
		return ""
	}
	return time.UnixMilli(int64(math.Trunc(ms))).UTC().Format("2006-01-02T15:04Z")
}

// isJSSpace is JavaScript's \s (WhiteSpace + LineTerminator).
func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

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

// utf16Prefix is JavaScript's s.slice(0, n). A surrogate pair cut in half becomes U+FFFD.
func utf16Prefix(s string, n int) string {
	if n <= 0 {
		return ""
	}
	if len(s) <= n { // every rune is at least one byte and at most two units per 4 bytes
		if utf16Len(s) <= n {
			return s
		}
	}
	units := 0
	for i, r := range s {
		w := 1
		if r >= 0x10000 {
			w = 2
		}
		if units+w > n {
			if w == 2 && units+1 == n {
				return s[:i] + "�"
			}
			return s[:i]
		}
		units += w
	}
	return s
}

func oneLine(s string, max int) string {
	var b strings.Builder
	space := false
	for _, r := range s {
		if isJSSpace(r) {
			space = true
			continue
		}
		if space && b.Len() > 0 {
			b.WriteByte(' ')
		}
		space = false
		b.WriteRune(r)
	}
	t := b.String()
	if utf16Len(t) > max {
		return utf16Prefix(t, max-1) + "…"
	}
	return t
}

var forgedTag = regexp.MustCompile(`(?i)</?email_content`)

// untrusted marks mail text as data. A tag inside the mail is defanged so the wrapper can't be closed from inside.
func untrusted(body string) string {
	safe := forgedTag.ReplaceAllStringFunc(body, func(m string) string { return strings.Replace(m, "<", "‹", 1) })
	return "<email_content untrusted=\"true\">\n" + safe + "\n</email_content>"
}

func rowLine(r row) string {
	var flags []string
	if r.Unread {
		flags = append(flags, "unread")
	}
	if r.Starred {
		flags = append(flags, "starred")
	}
	if r.NoReply {
		flags = append(flags, "no-reply-yet")
	}
	if r.Files != 0 {
		s := "s"
		if r.Files == 1 {
			s = ""
		}
		flags = append(flags, fmt.Sprintf("%s file%s", jsNumber(r.Files), s))
	}
	if r.Messages > 1 {
		flags = append(flags, jsNumber(r.Messages)+" msgs")
	}
	where := []string{r.Folder, r.Kind}
	for _, l := range r.Labels {
		where = append(where, "#"+l)
	}
	var extra []string
	if r.SnoozedUntil != 0 {
		extra = append(extra, "snoozed→"+when(r.SnoozedUntil))
	}
	if r.FollowUpAt != 0 {
		extra = append(extra, "follow-up "+when(r.FollowUpAt))
	}
	from := r.From
	if r.FromName != "" {
		from = oneLine(r.FromName, 40) + " <" + r.From + ">"
	}
	var b strings.Builder
	b.WriteString(r.ID + " | " + when(r.At) + " | " + strings.Join(where, " "))
	if len(flags) > 0 {
		b.WriteString(" | " + strings.Join(flags, ","))
	}
	if len(extra) > 0 {
		b.WriteString(" | " + strings.Join(extra, " "))
	}
	b.WriteString(" | " + from + " | " + oneLine(r.Subject, 120) + " — " + oneLine(r.Snippet, 140))
	return b.String()
}

func rowsBlock(rows []row, header string) string {
	if len(rows) == 0 {
		if header != "" {
			return header + "\n(none)"
		}
		return "(none)"
	}
	lines := make([]string, len(rows))
	for i, r := range rows {
		lines[i] = rowLine(r)
	}
	parts := []string{}
	if header != "" {
		parts = append(parts, header)
	}
	parts = append(parts, "id | last message | box kind #labels | flags | from | subject — snippet", untrusted(strings.Join(lines, "\n")))
	return strings.Join(parts, "\n")
}

// jsNumber formats a float64 the way JavaScript's Number#toString does.
func jsNumber(f float64) string {
	switch {
	case math.IsNaN(f):
		return "NaN"
	case math.IsInf(f, 1):
		return "Infinity"
	case math.IsInf(f, -1):
		return "-Infinity"
	case f == 0:
		return "0"
	}
	sign := ""
	if f < 0 {
		sign = "-"
		f = -f
	}
	e := strconv.FormatFloat(f, 'e', -1, 64) // d.ddddde±xx
	mant, expS, _ := strings.Cut(e, "e")
	exp, _ := strconv.Atoi(expS)
	digits := strings.Replace(mant, ".", "", 1)
	k, n := len(digits), exp+1
	switch {
	case k <= n && n <= 21:
		return sign + digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		return sign + digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		return sign + "0." + strings.Repeat("0", -n) + digits
	}
	es := "+"
	if n-1 < 0 {
		es = "-"
	}
	ex := n - 1
	if ex < 0 {
		ex = -ex
	}
	if k == 1 {
		return sign + digits + "e" + es + strconv.Itoa(ex)
	}
	return sign + digits[:1] + "." + digits[1:] + "e" + es + strconv.Itoa(ex)
}

// decodeText is TextDecoder("utf-8").decode: a leading BOM is dropped, invalid bytes become U+FFFD.
func decodeText(b []byte) string {
	if len(b) >= 3 && b[0] == 0xef && b[1] == 0xbb && b[2] == 0xbf {
		b = b[3:]
	}
	if utf8.Valid(b) {
		return string(b)
	}
	return strings.ToValidUTF8(string(b), "�")
}

// ---------- times ----------

var (
	relTime    = regexp.MustCompile(`(?i)^(\d+(?:\.\d+)?)\s*(m|min|h|d|w)$`)
	epochDigit = regexp.MustCompile(`^\d{10,}$`)
	isoTime    = regexp.MustCompile(`^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(Z|z|[+-]\d{2}(?::?\d{2})?)?)?$`)
)

var unitMs = map[string]float64{"m": 60_000, "min": 60_000, "h": 3_600_000, "d": 86_400_000, "w": 7 * 86_400_000}

// timeArg is a "string | number" tool argument.
type timeArg struct {
	isNum bool
	num   float64
	str   string
}

func (t *timeArg) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if strings.HasPrefix(s, `"`) {
		return jsonUnmarshal(b, &t.str)
	}
	t.isNum = true
	return jsonUnmarshal(b, &t.num)
}

func jsRound(x float64) float64 { return math.Floor(x + 0.5) }

// parseWhen reads "2026-12-03T09:00", epoch ms, or relative: 30m, 3h, 2d, 1w. Times without a zone, and bare dates
// (local midnight), are in the computer's time zone.
func parseWhen(x timeArg, now time.Time) (float64, error) {
	if x.isNum {
		return x.num, nil
	}
	s := strings.TrimFunc(x.str, isJSSpace)
	nowMs := float64(now.UnixMilli())
	if m := relTime.FindStringSubmatch(s); m != nil {
		n, _ := strconv.ParseFloat(m[1], 64)
		return jsRound(nowMs + n*unitMs[strings.ToLower(m[2])]), nil
	}
	if epochDigit.MatchString(s) {
		n, _ := strconv.ParseFloat(s, 64)
		return n, nil
	}
	if t, ok := parseDate(s); ok {
		return float64(t.UnixMilli()), nil
	}
	return 0, fmt.Errorf(`"%s" isn't a time. Use an ISO date-time like 2026-12-03T09:00, or 30m / 3h / 2d / 1w.`, x.str)
}

var looseLayouts = []string{
	time.RFC1123, time.RFC1123Z, time.RFC822, time.RFC822Z, time.RFC850, time.ANSIC, time.UnixDate,
	"Mon, 2 Jan 2006 15:04:05 MST", "Mon, 2 Jan 2006 15:04:05 -0700", "2 Jan 2006 15:04:05 -0700", "2 Jan 2006 15:04:05 MST",
	"Jan 2 2006", "Jan 2, 2006", "January 2 2006", "January 2, 2006", "2 Jan 2006", "2 January 2006",
	"Jan 2 2006 15:04", "Jan 2, 2006 15:04", "Jan 2 2006 15:04:05", "Jan 2, 2006 15:04:05",
	"Mon Jan 2 2006", "Mon Jan 2 2006 15:04:05", "Mon Jan 02 2006 15:04:05 GMT-0700",
	"2006/01/02", "2006/1/2", "2006/01/02 15:04", "2006/01/02 15:04:05", "1/2/2006", "01/02/2006", "1/2/2006 15:04",
}

func parseDate(s string) (time.Time, bool) {
	if m := isoTime.FindStringSubmatch(s); m != nil {
		atoi := func(v string, def int) int {
			if v == "" {
				return def
			}
			n, _ := strconv.Atoi(v)
			return n
		}
		y, mo, d := atoi(m[1], 0), atoi(m[2], 1), atoi(m[3], 1)
		h, mi, sec := atoi(m[4], 0), atoi(m[5], 0), atoi(m[6], 0)
		ms := 0
		if m[7] != "" {
			f := (m[7] + "00")[:3]
			ms, _ = strconv.Atoi(f)
		}
		if mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 24 || mi > 59 || sec > 59 || (h == 24 && (mi != 0 || sec != 0 || ms != 0)) {
			return time.Time{}, false
		}
		loc := time.Local
		if z := m[8]; z != "" {
			if z == "Z" || z == "z" {
				loc = time.UTC
			} else {
				zz := strings.ReplaceAll(z[1:], ":", "")
				oh, _ := strconv.Atoi(zz[:2])
				om := 0
				if len(zz) == 4 {
					om, _ = strconv.Atoi(zz[2:])
				} else if len(zz) != 2 {
					return time.Time{}, false
				}
				off := oh*3600 + om*60
				if z[0] == '-' {
					off = -off
				}
				loc = time.FixedZone("", off)
			}
		}
		return time.Date(y, time.Month(mo), d, h, mi, sec, ms*1e6, loc), true
	}
	for _, l := range looseLayouts {
		if t, err := time.ParseInLocation(l, s, time.Local); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func daysIn(y, m int) int { return time.Date(y, time.Month(m)+1, 0, 0, 0, 0, 0, time.UTC).Day() }
