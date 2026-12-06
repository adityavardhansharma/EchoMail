package mailfiles

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

// TestCharsetParity decodes random byte strings and compares with Electron's TextDecoder (testdata/gen/gencharsets.cjs).
func TestCharsetParity(t *testing.T) {
	raw, err := os.ReadFile("testdata/charsets.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Enc, Hex, Out string }
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	fails := map[string]int{}
	for _, c := range cases {
		b, _ := hex.DecodeString(c.Hex)
		if got := textDecode(string(b), c.Enc); got != c.Out {
			if fails[c.Enc] < 3 {
				t.Errorf("%s %s: got %+q want %+q", c.Enc, c.Hex, got, c.Out)
			}
			fails[c.Enc]++
		}
	}
	if len(fails) > 0 {
		t.Errorf("mismatches per encoding: %v", fails)
	}
}
