package mailfiles

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"
)

// Goldens come from the TypeScript implementation (testdata/gen/goldens.cjs, run under Electron with
// TZ=America/New_York). Strings longer than 4096 UTF-16 units are compared by sha256.

var nyc = func() *time.Location {
	l, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return l
}()

func squash(v any) any {
	switch x := v.(type) {
	case string:
		if n := utf16Len(x); n > 4096 {
			sum := sha256.Sum256([]byte(x))
			return fmt.Sprintf("sha256:%s:%d", hex.EncodeToString(sum[:]), n)
		}
		return x
	case []any:
		for i := range x {
			x[i] = squash(x[i])
		}
		return x
	case map[string]any:
		for k := range x {
			x[k] = squash(x[k])
		}
		return x
	}
	return v
}

func generic(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return squash(out)
}

func loadGolden(t *testing.T, name string, v any) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata/golden", name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatal(err)
	}
}

// diff reports the first differing path.
func diff(path string, a, b any) string {
	switch x := a.(type) {
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok {
			return fmt.Sprintf("%s: got %v want %v", path, a, b)
		}
		keys := map[string]bool{}
		for k := range x {
			keys[k] = true
		}
		for k := range y {
			keys[k] = true
		}
		ks := make([]string, 0, len(keys))
		for k := range keys {
			ks = append(ks, k)
		}
		sort.Strings(ks)
		for _, k := range ks {
			if d := diff(path+"."+k, x[k], y[k]); d != "" {
				return d
			}
		}
		return ""
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return fmt.Sprintf("%s: got %d items %.300v want %.300v", path, len(x), a, b)
		}
		for i := range x {
			if d := diff(fmt.Sprintf("%s[%d]", path, i), x[i], y[i]); d != "" {
				return d
			}
		}
		return ""
	}
	if !reflect.DeepEqual(a, b) {
		return fmt.Sprintf("%s: got %#v want %#v", path, a, b)
	}
	return ""
}

func TestEmlParity(t *testing.T) {
	var want map[string]any
	loadGolden(t, "eml.json", &want)
	if len(want) < 60 {
		t.Fatalf("only %d goldens", len(want))
	}
	for name, w := range want {
		raw, err := os.ReadFile(filepath.Join("testdata/corpus", name))
		if err != nil {
			t.Fatal(err)
		}
		got := generic(t, parseEml(string(raw), nyc))
		if d := diff(name, got, w); d != "" {
			t.Error(d)
		}
	}
}

func bigMbox(t testing.TB) string {
	t.Helper()
	f, err := os.Open("testdata/corpus/big.mbox.gz")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "big.mbox")
	out, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, zr); err != nil {
		t.Fatal(err)
	}
	out.Close()
	return p
}

func readAllChunks(t *testing.T, s *Source, max int, lim limits) []ImportChunk {
	var out []ImportChunk
	var off int64
	for range 10000 {
		c := readImportSource(s, off, max, lim, nyc)
		out = append(out, c)
		if !c.OK || c.Done {
			break
		}
		off = c.NextOffset
	}
	return out
}

func TestMboxParity(t *testing.T) {
	var want map[string]any
	loadGolden(t, "mbox.json", &want)
	paths := map[string]string{"big": bigMbox(t)}
	for _, n := range []string{"basic", "noeol", "empty", "nofrom", "many"} {
		paths[n] = filepath.Join("testdata/corpus", n+".mbox")
	}
	scaled := limits{chunk: 64, maxChunk: 768, batch: 96}
	for key, w := range want {
		name, mode, _ := strings.Cut(key, "/")
		s := &Source{Kind: "mbox", Path: paths[name]}
		var got []ImportChunk
		switch mode {
		case "scaled":
			got = readAllChunks(t, s, 40, scaled)
		case "mid":
			got = []ImportChunk{readImportSource(s, 34003432+5, 40, defaultLimits, nyc)}
		default:
			var max int
			fmt.Sscanf(mode, "max%d", &max)
			got = readAllChunks(t, s, max, defaultLimits)
		}
		if d := diff(key, generic(t, got), w); d != "" {
			t.Error(d)
		}
	}
}

func TestEmlImportParity(t *testing.T) {
	var want struct {
		Max2  []map[string]any `json:"max2"`
		Paths []string         `json:"paths"`
	}
	loadGolden(t, "eml-import.json", &want)
	chunks := readAllChunks(t, &Source{Kind: "eml", Paths: want.Paths}, 2, defaultLimits)
	var got []any
	for _, c := range chunks {
		subj := []any{}
		for _, m := range c.Messages {
			subj = append(subj, m.Subject)
		}
		got = append(got, map[string]any{"ok": c.OK, "messages": subj, "failed": float64(c.Failed), "nextOffset": float64(c.NextOffset), "done": c.Done})
	}
	var w []any
	for _, m := range want.Max2 {
		w = append(w, m)
	}
	if d := diff("eml-import", got, w); d != "" {
		t.Error(d)
	}
}

func TestFingerprintParity(t *testing.T) {
	var want []struct {
		File        string   `json:"file"`
		Paths       []string `json:"paths"`
		Fingerprint string   `json:"fingerprint"`
	}
	loadGolden(t, "fingerprints.json", &want)
	pin := time.Unix(1700000000, 123456000)
	dir := t.TempDir()
	big := bigMbox(t)
	for _, w := range want {
		var s *Source
		if w.File != "" {
			p := filepath.Join(dir, w.File)
			src := filepath.Join("testdata/corpus", w.File)
			if w.File == "big.mbox" {
				src = big
			}
			b, err := os.ReadFile(src)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, b, 0o644); err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(p, pin, pin); err != nil {
				t.Fatal(err)
			}
			s = &Source{Kind: "mbox", Path: p}
		} else {
			s = &Source{Kind: "eml", Paths: w.Paths}
		}
		got, err := fingerprintOf(s)
		if err != nil {
			t.Fatal(err)
		}
		if got != w.Fingerprint {
			t.Errorf("%s%v: got %s want %s", w.File, w.Paths, got, w.Fingerprint)
		}
	}
}

type exportCase struct {
	Item struct {
		ExportItemWire
		Attachments []struct {
			Filename    string `json:"filename"`
			ContentType string `json:"contentType"`
			ContentID   string `json:"contentId"`
			Inline      bool   `json:"inline"`
			Data        string `json:"data"`
		} `json:"attachments"`
	} `json:"item"`
	Seed string `json:"seed"`
	Eml  string `json:"eml"`
	Mbox string `json:"mbox"`
	Name string `json:"name"`
}

// fakeBlobs serves export attachments by id.
type fakeBlobs map[string][]byte

func (f fakeBlobs) open(_ context.Context, _, kind, id string) (io.ReadCloser, string, error) {
	b, ok := f[kind+"/"+id]
	if !ok {
		return nil, "", ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(b)), "application/octet-stream", nil
}

func (c *exportCase) wire(t *testing.T, blobs fakeBlobs, prefix string) ExportItemWire {
	it := c.Item.ExportItemWire
	it.Attachments = nil
	for i, a := range c.Item.Attachments {
		id := fmt.Sprintf("%s-%d", prefix, i)
		b, err := base64Std.DecodeString(a.Data)
		if err != nil {
			t.Fatal(err)
		}
		blobs["att/"+id] = b
		it.Attachments = append(it.Attachments, ExportAttachment{ID: id, Filename: a.Filename, ContentType: a.ContentType, ContentID: a.ContentID, Inline: a.Inline})
	}
	return it
}

func TestExportParity(t *testing.T) {
	var cases []exportCase
	loadGolden(t, "export.json", &cases)
	for i, c := range cases {
		blobs := fakeBlobs{}
		it := c.wire(t, blobs, fmt.Sprint(i))
		o := opener{ctx: context.Background(), d: &Deps{OpenBlob: blobs.open}}
		m, _, err := toBuildMail(&it, o)
		if err != nil {
			t.Fatal(err)
		}
		var eml bytes.Buffer
		if err := writeEml(&eml, m, c.Seed); err != nil {
			t.Fatal(err)
		}
		if eml.String() != c.Eml {
			t.Errorf("case %d eml differs:\n got %.400q\nwant %.400q", i, eml.String(), c.Eml)
		}
		m, _, _ = toBuildMail(&it, o)
		var mb bytes.Buffer
		mb.WriteString(mboxFromLine(it.From.Address, it.Date))
		mw := newMboxWriter(&mb)
		if err := writeEml(mw, m, c.Seed); err != nil {
			t.Fatal(err)
		}
		mw.Close()
		if mb.String() != c.Mbox {
			t.Errorf("case %d mbox differs:\n got %.400q\nwant %.400q", i, mb.String(), c.Mbox)
		}
		name, err := emlName(it.Date, it.Subject, i+1)
		if err != nil || name != c.Name {
			t.Errorf("case %d name: got %q want %q (%v)", i, name, c.Name, err)
		}
	}
}

var base64Std = base64.StdEncoding

func TestFuzzParity(t *testing.T) {
	var cases []struct {
		Hex string `json:"hex"`
		Out any    `json:"out"`
	}
	loadGolden(t, "fuzz.json", &cases)
	fails := 0
	for i, c := range cases {
		raw, _ := hex.DecodeString(c.Hex)
		if d := diff(fmt.Sprint(i), generic(t, parseEml(string(raw), nyc)), squash(c.Out)); d != "" {
			if fails < 10 {
				t.Error(d)
			}
			fails++
		}
	}
	if fails > 0 {
		t.Errorf("%d of %d differ", fails, len(cases))
	}
}
