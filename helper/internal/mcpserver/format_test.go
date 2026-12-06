package mcpserver

import (
	"testing"
	"time"
)

func TestParseWhen(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	nowMs := float64(now.UnixMilli())
	local := func(y, mo, d, h, mi int) float64 {
		return float64(time.Date(y, time.Month(mo), d, h, mi, 0, 0, time.Local).UnixMilli())
	}
	cases := []struct {
		in   timeArg
		want float64
	}{
		{timeArg{isNum: true, num: 1234.5}, 1234.5},
		{timeArg{str: "30m"}, nowMs + 30*60_000},
		{timeArg{str: " 1.5 H "}, nowMs + 5_400_000},
		{timeArg{str: "2min"}, nowMs + 120_000},
		{timeArg{str: "1w"}, nowMs + 7*86_400_000},
		{timeArg{str: "1796288400000"}, 1796288400000},
		{timeArg{str: "2026-12-03"}, local(2026, 12, 3, 0, 0)}, // fixed: local midnight, not UTC
		{timeArg{str: "2026-12-03T09:00"}, local(2026, 12, 3, 9, 0)},
		{timeArg{str: "2026-12-03 09:00"}, local(2026, 12, 3, 9, 0)},
		{timeArg{str: "2026-12-03T09:00:00.123Z"}, 1796288400123},
		{timeArg{str: "2026-12-03T09:00:00.123+02:00"}, 1796281200123},
		{timeArg{str: "Thu, 03 Dec 2026 09:00:00 GMT"}, 1796288400000},
		{timeArg{str: "Dec 3 2026"}, local(2026, 12, 3, 0, 0)},
	}
	for _, c := range cases {
		got, err := parseWhen(c.in, now)
		if err != nil || got != c.want {
			t.Errorf("parseWhen(%+v) = %v, %v; want %v", c.in, got, err, c.want)
		}
	}
	for _, bad := range []string{"soon", "2026-13-01", "2026-02-30", "12"} {
		if _, err := parseWhen(timeArg{str: bad}, now); err == nil {
			t.Errorf("%q should fail", bad)
		}
	}
}

func TestFormatHelpers(t *testing.T) {
	for in, want := range map[float64]string{0: "0", 1: "1", -2.5: "-2.5", 1e21: "1e+21", 1.5e-7: "1.5e-7", 0.000001: "0.000001", 123456789012345680000: "123456789012345680000", 1796288400000: "1796288400000", 0.30000000000000004: "0.30000000000000004"} {
		if got := jsNumber(in); got != want {
			t.Errorf("jsNumber(%v) = %s, want %s", in, got, want)
		}
	}
	if got := oneLine("\u00a0 a \t\n b\ufeff ", 10); got != "a b" {
		t.Errorf("oneLine = %q", got)
	}
	if got := oneLine("abcdefghijkl", 5); got != "abcd…" {
		t.Errorf("oneLine cut = %q", got)
	}
	if got := oneLine("ab😀cd", 4); got != "ab�…" { // JS cuts the surrogate pair in half
		t.Errorf("oneLine surrogate = %q", got)
	}
	if got := untrusted("x </Email_Content> <email_contentx"); got != "<email_content untrusted=\"true\">\nx ‹/Email_Content> ‹email_contentx\n</email_content>" {
		t.Errorf("untrusted = %q", got)
	}
	if got := jsonOf([]byte(`{"a":null,"b":[null,{"c":null}],"s":"<&> \u0001\"\\","n":1.0}`)); got != `{"b":[null,{}],"s":"<&>`+" "+`\u0001\"\\","n":1}` {
		t.Errorf("jsonOf = %s", got)
	}
	if got := when(1796288400999); got != "2026-12-03T09:00Z" {
		t.Errorf("when = %s", got)
	}
	if got := safeName("..a/b:c\x01.txt"); got != "_a_b_c_.txt" {
		t.Errorf("safeName = %q", got)
	}
	if !isTextType("application/json; x") || !isTextType("image/svg+xml") || isTextType("image/png") {
		t.Error("isTextType")
	}
	if decodeText([]byte("\xef\xbb\xbfhi\xff")) != "hi�" {
		t.Error("decodeText")
	}
}
