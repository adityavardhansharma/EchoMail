package mailfiles

// Date.parse and Date formatting as V8 does them (src/date/dateparser*.{h,cc}, src/date/date.cc, V8 15.6).
// The parser accepts ES5 ISO strings and the permissive "legacy" formats; times without a zone are local.

import (
	"fmt"
	"math"
	"time"
)

const dpNone = math.MaxInt32

type dpToken struct {
	tag    int // see dpTag*
	length int
	value  int
}

const (
	dpInvalid   = -6
	dpUnknown   = -5
	dpSpace     = -4
	dpNumber    = -3
	dpSymbol    = -2
	dpEnd       = -1
	kwMonth     = 1
	kwZone      = 2
	kwTimeSep   = 3
	kwAmPm      = 4
	kwInvalidKw = 0
)

func (t dpToken) isNumber() bool           { return t.tag == dpNumber }
func (t dpToken) isSymbol(c byte) bool     { return t.tag == dpSymbol && t.value == int(c) }
func (t dpToken) isEnd() bool              { return t.tag == dpEnd }
func (t dpToken) isKeyword() bool          { return t.tag >= 0 }
func (t dpToken) isFixedNumber(n int) bool { return t.tag == dpNumber && t.length == n }
func (t dpToken) isSign() bool             { return t.tag == dpSymbol && (t.value == '-' || t.value == '+') }
func (t dpToken) sign() int                { return 44 - t.value }
func (t dpToken) isKeywordZ() bool         { return t.tag == kwZone && t.length == 1 && t.value == 0 }

var dpKeywords = []struct {
	pre   [3]byte
	typ   int
	value int
}{
	{[3]byte{'j', 'a', 'n'}, kwMonth, 1}, {[3]byte{'f', 'e', 'b'}, kwMonth, 2}, {[3]byte{'m', 'a', 'r'}, kwMonth, 3},
	{[3]byte{'a', 'p', 'r'}, kwMonth, 4}, {[3]byte{'m', 'a', 'y'}, kwMonth, 5}, {[3]byte{'j', 'u', 'n'}, kwMonth, 6},
	{[3]byte{'j', 'u', 'l'}, kwMonth, 7}, {[3]byte{'a', 'u', 'g'}, kwMonth, 8}, {[3]byte{'s', 'e', 'p'}, kwMonth, 9},
	{[3]byte{'o', 'c', 't'}, kwMonth, 10}, {[3]byte{'n', 'o', 'v'}, kwMonth, 11}, {[3]byte{'d', 'e', 'c'}, kwMonth, 12},
	{[3]byte{'a', 'm', 0}, kwAmPm, 0}, {[3]byte{'p', 'm', 0}, kwAmPm, 12},
	{[3]byte{'u', 't', 0}, kwZone, 0}, {[3]byte{'u', 't', 'c'}, kwZone, 0}, {[3]byte{'z', 0, 0}, kwZone, 0},
	{[3]byte{'g', 'm', 't'}, kwZone, 0}, {[3]byte{'c', 'd', 't'}, kwZone, -5}, {[3]byte{'c', 's', 't'}, kwZone, -6},
	{[3]byte{'e', 'd', 't'}, kwZone, -4}, {[3]byte{'e', 's', 't'}, kwZone, -5}, {[3]byte{'m', 'd', 't'}, kwZone, -6},
	{[3]byte{'m', 's', 't'}, kwZone, -7}, {[3]byte{'p', 'd', 't'}, kwZone, -7}, {[3]byte{'p', 's', 't'}, kwZone, -8},
	{[3]byte{'t', 0, 0}, kwTimeSep, 0},
}

// dpReader is V8's InputReader over a one-byte string. ch == 0 means end (a NUL also ends it, as in V8).
type dpReader struct {
	s     string
	index int
	ch    int
}

func (r *dpReader) next() {
	if r.index < len(r.s) {
		r.ch = int(r.s[r.index])
	} else {
		r.ch = 0
	}
	r.index++
}

func dpIsWhite(c int) bool        { return c == '\t' || c == '\v' || c == '\f' || c == ' ' || c == 0xa0 }
func dpIsWhiteOrLT(c int) bool    { return dpIsWhite(c) || c == '\r' || c == '\n' }
func (r *dpReader) isDigit() bool { return r.ch >= '0' && r.ch <= '9' }

func (r *dpReader) scan() dpToken {
	pre := r.index
	if r.ch == 0 {
		return dpToken{dpEnd, 0, -1}
	}
	if r.isDigit() {
		n, i := 0, 0
		for r.ch == '0' {
			r.next()
		}
		for r.isDigit() {
			if i < 9 {
				n = n*10 + r.ch - '0'
			}
			i++
			r.next()
		}
		return dpToken{dpNumber, r.index - pre, n}
	}
	for _, c := range []int{':', '-', '+', '.', ')'} {
		if r.ch == c {
			r.next()
			return dpToken{dpSymbol, 1, c}
		}
	}
	if r.ch >= 'A' && !dpIsWhite(r.ch) {
		var buf [3]byte
		l := 0
		for ; r.ch >= 'A' && !dpIsWhite(r.ch); r.next() {
			if l < 3 {
				buf[l] = byte(r.ch | 0x20)
			}
			l++
		}
		for _, k := range dpKeywords {
			if k.pre == buf && (l <= 3 || k.typ == kwMonth) {
				return dpToken{k.typ, l, k.value}
			}
		}
		return dpToken{kwInvalidKw, l, 0}
	}
	if dpIsWhiteOrLT(r.ch) {
		r.next()
		return dpToken{dpSpace, r.index - pre, -1}
	}
	if r.ch == '(' {
		balance := 0
		for {
			if r.ch == ')' {
				balance--
			} else if r.ch == '(' {
				balance++
			}
			r.next()
			if !(balance > 0 && r.ch != 0) {
				break
			}
		}
		return dpToken{dpUnknown, 1, -1}
	}
	r.next()
	return dpToken{dpUnknown, 1, -1}
}

type dpScanner struct {
	in   *dpReader
	peek dpToken
}

func (s *dpScanner) next() dpToken {
	t := s.peek
	s.peek = s.in.scan()
	return t
}

func (s *dpScanner) skipSymbol(c byte) bool {
	if s.peek.isSymbol(c) {
		s.peek = s.in.scan()
		return true
	}
	return false
}

func between(x, lo, hi int) bool { return uint(x-lo) <= uint(hi-lo) }

type dpTZ struct{ sign, hour, minute int }

func (z *dpTZ) set(h int) {
	z.sign = 1
	if h < 0 {
		z.sign = -1
	}
	z.hour = h * z.sign
	z.minute = 0
}
func (z *dpTZ) setSign(s int) {
	z.sign = 1
	if s < 0 {
		z.sign = -1
	}
}
func (z *dpTZ) isExpecting(n int) bool {
	return z.hour != dpNone && z.minute == dpNone && between(n, 0, 59)
}
func (z *dpTZ) isUTC() bool   { return z.hour == 0 && z.minute == 0 }
func (z *dpTZ) isEmpty() bool { return z.hour == dpNone }

type dpTime struct {
	comp       [4]int
	index      int
	hourOffset int
}

func (t *dpTime) isEmpty() bool { return t.index == 0 }
func (t *dpTime) isExpecting(n int) bool {
	return (t.index == 1 && between(n, 0, 59)) || (t.index == 2 && between(n, 0, 59)) || (t.index == 3 && between(n, 0, 999))
}
func (t *dpTime) add(n int) bool {
	if t.index < 4 {
		t.comp[t.index] = n
		t.index++
		return true
	}
	return false
}
func (t *dpTime) addFinal(n int) bool {
	if !t.add(n) {
		return false
	}
	for t.index < 4 {
		t.comp[t.index] = 0
		t.index++
	}
	return true
}

type dpDay struct {
	comp       [3]int
	index      int
	namedMonth int
	iso        bool
}

func (d *dpDay) add(n int) bool {
	if d.index < 3 {
		d.comp[d.index] = n
		d.index++
		return true
	}
	return false
}

func readMilliseconds(t dpToken) int {
	n, l := t.value, t.length
	if l < 3 {
		if l == 1 {
			n *= 100
		} else if l == 2 {
			n *= 10
		}
	} else if l > 3 {
		if l > 9 {
			l = 9
		}
		f := 1
		for {
			f *= 10
			l--
			if l <= 3 {
				break
			}
		}
		n /= f
	}
	return n
}

func parseES5(s *dpScanner, day *dpDay, tm *dpTime, tz *dpTZ) dpToken {
	if s.peek.isSign() {
		signTok := s.next()
		if !s.peek.isFixedNumber(6) {
			return signTok
		}
		sign := signTok.sign()
		year := s.next().value
		if sign < 0 && year == 0 {
			return signTok
		}
		day.add(sign * year)
	} else if s.peek.isFixedNumber(4) {
		day.add(s.next().value)
	} else {
		return s.next()
	}
	if s.skipSymbol('-') {
		if !s.peek.isFixedNumber(2) || !between(s.peek.value, 1, 12) {
			return s.next()
		}
		day.add(s.next().value)
		if s.skipSymbol('-') {
			if !s.peek.isFixedNumber(2) || !between(s.peek.value, 1, 31) {
				return s.next()
			}
			day.add(s.next().value)
		}
	}
	if s.peek.tag != kwTimeSep {
		if !s.peek.isEnd() {
			return s.next()
		}
	} else {
		invalid := dpToken{dpInvalid, 0, -1}
		s.next()
		if !s.peek.isFixedNumber(2) || !between(s.peek.value, 0, 24) {
			return invalid
		}
		hour24 := s.peek.value == 24
		tm.add(s.next().value)
		if !s.skipSymbol(':') {
			return invalid
		}
		if !s.peek.isFixedNumber(2) || !between(s.peek.value, 0, 59) || (hour24 && s.peek.value > 0) {
			return invalid
		}
		tm.add(s.next().value)
		if s.skipSymbol(':') {
			if !s.peek.isFixedNumber(2) || !between(s.peek.value, 0, 59) || (hour24 && s.peek.value > 0) {
				return invalid
			}
			tm.add(s.next().value)
			if s.skipSymbol('.') {
				if !s.peek.isNumber() || (hour24 && s.peek.value > 0) {
					return invalid
				}
				tm.add(readMilliseconds(s.next()))
			}
		}
		if s.peek.isKeywordZ() {
			s.next()
			tz.set(0)
		} else if s.peek.isSymbol('+') || s.peek.isSymbol('-') {
			if s.next().value == '+' {
				tz.setSign(1)
			} else {
				tz.setSign(-1)
			}
			if s.peek.isFixedNumber(4) {
				hm := s.next().value
				h, m := hm/100, hm%100
				if !between(h, 0, 23) || !between(m, 0, 59) {
					return invalid
				}
				tz.hour, tz.minute = h, m
			} else {
				if !s.peek.isFixedNumber(2) || !between(s.peek.value, 0, 23) {
					return invalid
				}
				tz.hour = s.next().value
				if !s.skipSymbol(':') {
					return invalid
				}
				if !s.peek.isFixedNumber(2) || !between(s.peek.value, 0, 59) {
					return invalid
				}
				tz.minute = s.next().value
			}
		}
		if !s.peek.isEnd() {
			return invalid
		}
	}
	if tz.isEmpty() && tm.isEmpty() {
		tz.set(0)
	}
	day.iso = true
	return dpToken{dpEnd, 0, -1}
}

// v8Parse returns year, month (0-based), day, h, m, s, ms and the UTC offset in seconds (ok=false: none).
func v8Parse(str string) (out [7]int, offset int, hasOffset bool, ok bool) {
	in := &dpReader{s: str}
	in.next()
	sc := &dpScanner{in: in}
	sc.peek = in.scan()
	tz := dpTZ{dpNone, dpNone, dpNone}
	tm := dpTime{hourOffset: dpNone}
	day := dpDay{namedMonth: dpNone}

	tok := parseES5(sc, &day, &tm, &tz)
	if tok.tag == dpInvalid {
		return
	}
	hasNumber := day.index > 0
	for ; !tok.isEnd(); tok = sc.next() {
		switch {
		case tok.isNumber():
			hasNumber = true
			n := tok.value
			if sc.skipSymbol(':') {
				if sc.skipSymbol(':') {
					if !tm.isEmpty() {
						return
					}
					tm.add(n)
					tm.add(0)
				} else {
					if !tm.add(n) {
						return
					}
					if sc.peek.isSymbol('.') {
						sc.next()
					}
				}
			} else if sc.skipSymbol('.') && tm.isExpecting(n) {
				tm.add(n)
				if !sc.peek.isNumber() {
					return
				}
				ms := readMilliseconds(sc.next())
				if ms < 0 {
					return
				}
				tm.addFinal(ms)
			} else if tz.isExpecting(n) {
				tz.minute = n
			} else if tm.isExpecting(n) {
				tm.addFinal(n)
				p := sc.peek
				if !p.isEnd() && p.tag != dpSpace && !p.isKeywordZ() && !p.isSign() {
					return
				}
			} else {
				if !day.add(n) {
					return
				}
				sc.skipSymbol('-')
			}
		case tok.isKeyword():
			typ, val := tok.tag, tok.value
			if typ == kwAmPm && !tm.isEmpty() {
				tm.hourOffset = val
			} else if typ == kwMonth {
				day.namedMonth = val
				sc.skipSymbol('-')
			} else if typ == kwZone && hasNumber {
				tz.set(val)
			} else {
				if hasNumber {
					return
				}
				if sc.peek.isNumber() {
					return
				}
			}
		case tok.isSign() && (tz.isUTC() || !tm.isEmpty()):
			tz.setSign(tok.sign())
			n, length := 0, 0
			if sc.peek.isNumber() {
				nt := sc.next()
				length, n = nt.length, nt.value
			}
			hasNumber = true
			if sc.peek.isSymbol(':') {
				tz.hour, tz.minute = n, dpNone
			} else if length == 1 || length == 2 {
				tz.hour, tz.minute = n, 0
			} else if length == 3 || length == 4 {
				tz.hour, tz.minute = n/100, n%100
			} else {
				return
			}
		case (tok.isSign() || tok.isSymbol(')')) && hasNumber:
			return
		}
	}

	// DayComposer::Write
	if day.index < 1 {
		return
	}
	for day.index < 3 {
		day.comp[day.index] = 1
		day.index++
	}
	year, month, dd := 0, dpNone, dpNone
	if day.namedMonth == dpNone {
		if day.iso || (day.index == 3 && !between(day.comp[0], 1, 31)) {
			year, month, dd = day.comp[0], day.comp[1], day.comp[2]
		} else {
			month, dd = day.comp[0], day.comp[1]
			if day.index == 3 {
				year = day.comp[2]
			}
		}
	} else {
		month = day.namedMonth
		if day.index == 1 {
			dd = day.comp[0]
		} else if !between(day.comp[0], 1, 31) {
			year, dd = day.comp[0], day.comp[1]
		} else {
			dd, year = day.comp[0], day.comp[1]
		}
	}
	if !day.iso {
		if between(year, 0, 49) {
			year += 2000
		} else if between(year, 50, 99) {
			year += 1900
		}
	}
	if year < -(1<<30) || year > (1<<30)-1 || !between(month, 1, 12) || !between(dd, 1, 31) {
		return
	}
	// TimeComposer::Write
	for tm.index < 4 {
		tm.comp[tm.index] = 0
		tm.index++
	}
	h, mi, se, ms := tm.comp[0], tm.comp[1], tm.comp[2], tm.comp[3]
	if tm.hourOffset != dpNone {
		if !between(h, 0, 12) {
			return
		}
		h %= 12
		h += tm.hourOffset
	}
	if !between(h, 0, 23) || !between(mi, 0, 59) || !between(se, 0, 59) || !between(ms, 0, 999) {
		if h != 24 || mi != 0 || se != 0 || ms != 0 {
			return
		}
	}
	// TimeZoneComposer::Write
	if tz.sign != dpNone {
		if tz.hour == dpNone {
			tz.hour = 0
		}
		if tz.minute == dpNone {
			tz.minute = 0
		}
		total := uint32(tz.hour)*3600 + uint32(tz.minute)*60
		if total > (1<<30)-1 {
			return
		}
		offset = int(total)
		if tz.sign < 0 {
			offset = -offset
		}
		hasOffset = true
	}
	return [7]int{year, month - 1, dd, h, mi, se, ms}, offset, hasOffset, true
}

const maxTimeMs = 8.64e15

// daysFromCivil counts days from 1970-01-01 (proleptic Gregorian).
func daysFromCivil(y, m, d int64) int64 {
	if m <= 2 {
		y--
	}
	era := y
	if era < 0 {
		era -= 399
	}
	era /= 400
	yoe := y - era*400
	mp := (m + 9) % 12
	doy := (153*mp+2)/5 + d - 1
	doe := yoe*365 + yoe/4 - yoe/100 + doy
	return era*146097 + doe - 719468
}

// jsDateParse is Date.parse(s) for a one-byte string; ok=false is NaN. Local times use loc.
func jsDateParse(s string, loc *time.Location) (int64, bool) {
	f, offset, hasOffset, ok := v8Parse(s)
	if !ok {
		return 0, false
	}
	year := f[0]
	if year < -1000000 || year > 1000000 {
		return 0, false
	}
	day := daysFromCivil(int64(year), int64(f[1]+1), 1) + int64(f[2]) - 1
	date := float64(day)*86400000 + float64(int64(f[3])*3600000+int64(f[4])*60000+int64(f[5])*1000+int64(f[6]))
	if !hasOffset {
		if math.Abs(date) > maxTimeMs+864000000 {
			return 0, false
		}
		date -= float64(localOffsetMs(int64(date), loc))
	} else {
		date -= float64(offset) * 1000
	}
	if math.Abs(date) > maxTimeMs {
		return 0, false
	}
	return int64(date), true
}

// localOffsetMs is the zone offset for a local wall time, choosing the earlier offset in gaps and overlaps
// (ICU's UCAL_TZ_LOCAL_FORMER, which V8 uses).
func localOffsetMs(local int64, loc *time.Location) int64 {
	at := func(utcMs int64) int64 {
		_, off := time.UnixMilli(utcMs).In(loc).Zone()
		return int64(off) * 1000
	}
	before := at(local - 86400000)
	if t := local - before; at(t) == before {
		return before
	}
	after := at(local + 86400000)
	if t := local - after; at(t) == after {
		return after
	}
	return before
}

var (
	jsDays   = [...]string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}
	jsMonths = [...]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}
)

// civil splits epoch ms into UTC fields.
func civil(ms int64) (y, mo, d, h, mi, s, wd int) {
	days := ms / 86400000
	rem := ms % 86400000
	if rem < 0 {
		rem += 86400000
		days--
	}
	z := days + 719468
	era := z
	if era < 0 {
		era -= 146096
	}
	era /= 146097
	doe := z - era*146097
	yoe := (doe - doe/1460 + doe/36524 - doe/146096) / 365
	yy := yoe + era*400
	doy := doe - (365*yoe + yoe/4 - yoe/100)
	mp := (5*doy + 2) / 153
	dd := doy - (153*mp+2)/5 + 1
	mm := mp + 3
	if mm > 12 {
		mm -= 12
	}
	if mm <= 2 {
		yy++
	}
	wd = int((days%7 + 11) % 7) // 1970-01-01 was a Thursday
	return int(yy), int(mm), int(dd), int(rem / 3600000), int(rem / 60000 % 60), int(rem / 1000 % 60), wd
}

// toUTCString is Date.prototype.toUTCString for a valid time value.
func toUTCString(ms int64) string {
	if math.Abs(float64(ms)) > maxTimeMs {
		return "Invalid Date"
	}
	y, mo, d, h, mi, s, wd := civil(ms)
	year := fmt.Sprintf("%04d", y)
	if y < 0 {
		year = fmt.Sprintf("-%06d", -y)
	}
	return fmt.Sprintf("%s, %02d %s %s %02d:%02d:%02d GMT", jsDays[wd], d, jsMonths[mo-1], year, h, mi, s)
}

// isoDay is new Date(ms).toISOString().slice(0, 10).
func isoDay(ms int64) (string, error) {
	if math.Abs(float64(ms)) > maxTimeMs {
		return "", fmt.Errorf("invalid time value")
	}
	y, mo, d, _, _, _, _ := civil(ms)
	var year string
	switch {
	case y >= 0 && y <= 9999:
		year = fmt.Sprintf("%04d", y)
	case y < 0:
		year = fmt.Sprintf("-%06d", -y)
	default:
		year = fmt.Sprintf("+%06d", y)
	}
	return (year + fmt.Sprintf("-%02d-%02d", mo, d))[:10], nil
}
