package mailfiles

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// genMbox writes a deterministic mbox of about `size` bytes: mostly small text/HTML messages, some with
// attachments from 40 KB to 3 MB.
func genMbox(path string, size int64) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := bufio.NewWriterSize(f, 1<<20)
	r := rand.New(rand.NewSource(1))
	blob := make([]byte, 3<<20)
	r.Read(blob)
	var n int64
	for i := 0; n < size; i++ {
		var b strings.Builder
		fmt.Fprintf(&b, "From sender%d@x.test Thu Jan  1 00:00:00 2026\n", i%97)
		fmt.Fprintf(&b, "From: =?UTF-8?Q?Sender_=C3=A9_%d?= <sender%d@x.test>\nTo: me@x.test, \"Team, All\" <team@x.test>\n", i, i%97)
		fmt.Fprintf(&b, "Subject: Message number %d about =?utf-8?B?w5xiZXI=?= things\nDate: Tue, 03 Nov 2026 10:%02d:00 +0000\n", i, i%60)
		fmt.Fprintf(&b, "Message-ID: <m%d@x.test>\nX-Gmail-Labels: Inbox,Opened,Work\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=\"b%d\"\n\n", i, i)
		fmt.Fprintf(&b, "--b%d\nContent-Type: multipart/alternative; boundary=\"a%d\"\n\n--a%d\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: quoted-printable\n\n", i, i, i)
		for l := 0; l < 20+r.Intn(40); l++ {
			b.WriteString("Hello caf=C3=A9 line with some words in it and more words to make it long =\nenough.\n")
		}
		b.WriteString(">From a quoted line\n")
		fmt.Fprintf(&b, "--a%d\nContent-Type: text/html; charset=utf-8\n\n<html><body>%s</body></html>\n--a%d--\n", i, strings.Repeat("<p>Paragraph text &amp; more.</p>", 10+r.Intn(30)), i)
		if r.Intn(100) < 12 {
			sz := 40<<10 + r.Intn(3<<20-40<<10)
			fmt.Fprintf(&b, "--b%d\nContent-Type: application/octet-stream; name=\"file%d.bin\"\nContent-Disposition: attachment; filename=\"file%d.bin\"\nContent-Transfer-Encoding: base64\n\n", i, i, i)
			enc := base64.StdEncoding.EncodeToString(blob[:sz])
			for len(enc) > 76 {
				b.WriteString(enc[:76])
				b.WriteByte('\n')
				enc = enc[76:]
			}
			b.WriteString(enc + "\n")
		}
		fmt.Fprintf(&b, "--b%d--\n\n", i)
		k, err := w.WriteString(b.String())
		if err != nil {
			return err
		}
		n += int64(k)
	}
	return w.Flush()
}

// importAll runs the renderer's loop (max 40) and JSON-encodes every chunk, as the HTTP handler would.
func importAll(tb testing.TB, path string) (msgs int, chunks int) {
	s := &Source{Kind: "mbox", Path: path}
	var off int64
	for {
		c := readImportSource(s, off, 40, defaultLimits, time.UTC)
		if !c.OK {
			tb.Fatal(c.Error)
		}
		if err := json.NewEncoder(io.Discard).Encode(c); err != nil {
			tb.Fatal(err)
		}
		msgs += len(c.Messages)
		chunks++
		if c.Done {
			return
		}
		off = c.NextOffset
	}
}

func benchFile(tb testing.TB) string {
	if p := os.Getenv("MAILFILES_BENCH_MBOX"); p != "" {
		if _, err := os.Stat(p); err == nil {
			return p
		}
		if err := genMbox(p, 200<<20); err != nil {
			tb.Fatal(err)
		}
		return p
	}
	p := filepath.Join(tb.TempDir(), "bench.mbox")
	if err := genMbox(p, 200<<20); err != nil {
		tb.Fatal(err)
	}
	return p
}

func BenchmarkImport200MB(b *testing.B) {
	p := benchFile(b)
	st, _ := os.Stat(p)
	b.SetBytes(st.Size())
	b.ResetTimer()
	for b.Loop() {
		importAll(b, p)
	}
}

func vmHWM() int64 {
	b, _ := os.ReadFile("/proc/self/status")
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, "VmHWM:") {
			n, _ := strconv.ParseInt(strings.Fields(l)[1], 10, 64)
			return n << 10
		}
	}
	return -1
}

// TestImport200MBMemory reports wall time and peak RSS for a full import (MAILFILES_BENCH=1).
func TestImport200MBMemory(t *testing.T) {
	if os.Getenv("MAILFILES_BENCH") == "" {
		t.Skip("set MAILFILES_BENCH=1")
	}
	p := benchFile(t)
	st, _ := os.Stat(p)
	runtime.GC()
	_ = os.WriteFile("/proc/self/clear_refs", []byte("5"), 0) // reset VmHWM
	before := vmHWM()
	start := time.Now()
	msgs, chunks := importAll(t, p)
	el := time.Since(start)
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	t.Logf("%d MB, %d messages in %d chunks: %v (%.0f MB/s); VmHWM %d MB (before %d MB); Go heap sys %d MB, total alloc %d MB",
		st.Size()>>20, msgs, chunks, el.Round(time.Millisecond), float64(st.Size())/el.Seconds()/1e6, vmHWM()>>20, before>>20, ms.HeapSys>>20, ms.TotalAlloc>>20)
}
