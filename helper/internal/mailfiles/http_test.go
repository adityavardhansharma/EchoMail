package mailfiles

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func post(t *testing.T, url string, body any, out any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", url, bytes.NewReader(b))
	req.Header.Set("X-Echo-Session", "sess")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if err := json.Unmarshal(raw, out); err != nil {
		t.Fatalf("%s: %v: %s", url, err, raw)
	}
}

func server(t *testing.T, d Deps) (*httptest.Server, *Handler) {
	mux := http.NewServeMux()
	if d.Location == nil {
		d.Location = nyc
	}
	h := Routes(mux, d)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, h
}

func TestImportOverHTTPAndResume(t *testing.T) {
	state := t.TempDir()
	srv, _ := server(t, Deps{StateDir: state})
	mbox, _ := filepath.Abs("testdata/corpus/basic.mbox")
	var src ImportSource
	post(t, srv.URL+"/v1/import/open", map[string]any{"paths": []string{mbox}}, &src)
	if src.Format != "mbox" || src.Name != "basic.mbox" || src.Count != nil || len(src.Handle) != 18 || !strings.HasPrefix(src.Fingerprint, "mbox:433:") {
		t.Fatalf("source %+v", src)
	}
	st, err := os.Stat(filepath.Join(state, "import-sources.json"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("state file: %v %v", st, err)
	}
	// Read the first message, then "restart" and resume by fingerprint.
	var c1 map[string]any
	post(t, srv.URL+"/v1/import/read", map[string]any{"handle": src.Handle, "offset": 0, "max": 1}, &c1)
	if c1["ok"] != true || len(c1["messages"].([]any)) != 1 || c1["nextOffset"].(float64) != 115 {
		t.Fatalf("chunk %v", c1)
	}
	srv2, _ := server(t, Deps{StateDir: state})
	var again ImportSource
	post(t, srv2.URL+"/v1/import/reopen", map[string]any{"fingerprint": src.Fingerprint}, &again)
	if again.Handle != src.Handle {
		t.Fatalf("reopen %+v", again)
	}
	var c2 map[string]any
	post(t, srv2.URL+"/v1/import/read", map[string]any{"handle": again.Handle, "offset": 115}, &c2)
	var want map[string][]any
	loadGolden(t, "mbox.json", &want)
	golden := want["basic/max200"][0].(map[string]any)
	if c2["nextOffset"] != golden["nextOffset"] || len(c2["messages"].([]any)) != len(golden["messages"].([]any))-1 {
		t.Fatalf("resumed chunk %v", c2)
	}
	if d := diff("resume", c2["messages"], golden["messages"].([]any)[1:]); d != "" {
		t.Error(d)
	}
	// Unknown handle, bad offset, missing fingerprint, an .mbox plus an .eml.
	var e map[string]any
	post(t, srv2.URL+"/v1/import/read", map[string]any{"handle": "nope", "offset": 0}, &e)
	if e["ok"] != false || e["error"] != "Pick the file again." {
		t.Fatal(e)
	}
	post(t, srv2.URL+"/v1/import/read", map[string]any{"handle": "nope", "offset": -1}, &e)
	if e["error"] != "Bad request." {
		t.Fatal(e)
	}
	var null any = "x"
	post(t, srv2.URL+"/v1/import/reopen", map[string]any{"fingerprint": "mbox:1:2:3"}, &null)
	if null != nil {
		t.Fatal(null)
	}
	post(t, srv2.URL+"/v1/import/open", map[string]any{"paths": []string{mbox, "testdata/corpus/alt-lf.eml"}}, &e)
	if e["error"] != "Pick one .mbox file, or any number of .eml files." {
		t.Fatal(e)
	}
	tmp := t.TempDir()
	gone := filepath.Join(tmp, "GONE.EML")
	os.WriteFile(gone, []byte("Subject: x\r\n\r\n"), 0o644)
	var emls ImportSource
	post(t, srv2.URL+"/v1/import/open", map[string]any{"paths": []string{"testdata/corpus/alt-lf.eml", gone}}, &emls)
	os.Remove(gone)
	if emls.Format != "eml" || emls.Name != "2 .eml files" || emls.Count == nil || *emls.Count != 2 {
		t.Fatalf("%+v", emls)
	}
	var ec map[string]any
	post(t, srv2.URL+"/v1/import/read", map[string]any{"handle": emls.Handle, "offset": 0, "max": 40}, &ec)
	if ec["failed"].(float64) != 1 || ec["done"] != true || len(ec["messages"].([]any)) != 1 {
		t.Fatalf("%v", ec) // GONE.EML was deleted: counted as failed, like the TS
	}
}

func TestSourcesKeepTwenty(t *testing.T) {
	state := t.TempDir()
	st := newSourceStore(state)
	for range 25 {
		if _, err := st.open([]string{"testdata/corpus/basic.mbox"}); err != nil {
			t.Fatal(err)
		}
	}
	st2 := newSourceStore(state)
	st2.load()
	if len(st2.order) != 20 || st2.order[19] != st.order[24] || st2.order[0] != st.order[5] {
		t.Fatalf("kept %d", len(st2.order))
	}
}

func TestExportOverHTTP(t *testing.T) {
	var cases []exportCase
	loadGolden(t, "export.json", &cases)
	blobs := fakeBlobs{}
	var items []ExportItemWire
	for i := range cases {
		items = append(items, cases[i].wire(t, blobs, fmt.Sprint(i)))
	}
	// A body in storage and a missing attachment: the HTML comes from the blob, the attachment is skipped.
	html := "<p>stored body</p>"
	blobs["body/msg9"] = []byte(html)
	extra := items[1]
	extra.HTMLID = "msg9"
	extra.Attachments = []ExportAttachment{{ID: "gone", Filename: "gone.bin", ContentType: "application/octet-stream"}}

	for _, format := range []string{"mbox", "zip"} {
		srv, h := server(t, Deps{OpenBlob: blobs.open})
		k := 0
		h.seed = func() string { s := cases[k%len(cases)].Seed; k++; return s }
		out := filepath.Join(t.TempDir(), "export."+format)
		var begin map[string]string
		post(t, srv.URL+"/v1/export/begin", map[string]any{"path": out, "format": format}, &begin)
		for i := range items {
			var r itemResult
			post(t, srv.URL+"/v1/export/item", map[string]any{"id": begin["id"], "item": items[i]}, &r)
			if !r.OK || r.Written != 1 {
				t.Fatalf("item %d: %+v", i, r)
			}
		}
		var r itemResult
		post(t, srv.URL+"/v1/export/item", map[string]any{"id": begin["id"], "items": []ExportItemWire{extra}}, &r)
		if !r.OK || r.Written != 1 {
			t.Fatalf("extra: %+v", r)
		}
		var fin map[string]any
		post(t, srv.URL+"/v1/export/finish", map[string]any{"id": begin["id"]}, &fin)
		if fin["ok"] != true || fin["path"] != out || fin["count"].(float64) != float64(len(items)+1) {
			t.Fatalf("finish %v", fin)
		}
		var got []string
		if format == "mbox" {
			b, _ := os.ReadFile(out)
			want := ""
			for _, c := range cases {
				want += c.Mbox
			}
			if !strings.HasPrefix(string(b), want) {
				t.Fatalf("mbox differs from the goldens")
			}
			got = []string{string(b[len(want):])}
		} else {
			zr, err := zip.OpenReader(out)
			if err != nil {
				t.Fatal(err)
			}
			for i, f := range zr.File {
				rc, _ := f.Open()
				b, _ := io.ReadAll(rc)
				rc.Close()
				if i < len(cases) {
					if f.Name != cases[i].Name || string(b) != cases[i].Eml {
						t.Errorf("zip entry %d: %q", i, f.Name)
					}
				} else {
					got = append(got, string(b))
				}
			}
			zr.Close()
		}
		// The extra message: stored HTML, no attachment, so no multipart/mixed.
		m := parseEml(got[0], nyc)
		if m.HTML == nil || *m.HTML != html || len(m.Attachments) != 0 || len(got) != 1 {
			t.Errorf("%s extra message: html=%v attachments=%d", format, m.HTML, len(m.Attachments))
		}
	}
	// Cancel removes the partial file; unknown ids are refused.
	srv, _ := server(t, Deps{OpenBlob: blobs.open})
	out := filepath.Join(t.TempDir(), "x.zip")
	var begin map[string]string
	post(t, srv.URL+"/v1/export/begin", map[string]any{"path": out, "format": "zip"}, &begin)
	var fin map[string]any
	post(t, srv.URL+"/v1/export/finish", map[string]any{"id": begin["id"], "cancel": true}, &fin)
	if _, err := os.Stat(out); fin["ok"] != true || !os.IsNotExist(err) {
		t.Fatalf("cancel: %v %v", fin, err)
	}
	var r itemResult
	post(t, srv.URL+"/v1/export/item", map[string]any{"id": begin["id"], "item": items[0]}, &r)
	if r.OK || r.Error != "The export was closed." {
		t.Fatal(r)
	}
	post(t, srv.URL+"/v1/export/begin", map[string]any{"path": out, "format": "tar"}, &begin)
	if begin["error"] == "" {
		t.Fatal(begin)
	}
}

// A body that cannot be fetched fails the item; the archive is left intact for the next one.
func TestExportBodyMissing(t *testing.T) {
	srv, _ := server(t, Deps{OpenBlob: fakeBlobs{}.open})
	out := filepath.Join(t.TempDir(), "x.mbox")
	var begin map[string]string
	post(t, srv.URL+"/v1/export/begin", map[string]any{"path": out, "format": "mbox"}, &begin)
	var r itemResult
	post(t, srv.URL+"/v1/export/item", map[string]any{"id": begin["id"], "item": ExportItemWire{From: Addr{Address: "a@x.test"}, MessageID: "<m@x>", HTMLID: "nope"}}, &r)
	if r.OK || r.Written != 0 || !strings.Contains(r.Error, "message body") {
		t.Fatal(r)
	}
	post(t, srv.URL+"/v1/export/item", map[string]any{"id": begin["id"], "item": ExportItemWire{From: Addr{Address: "a@x.test"}, MessageID: "<m@x>", Text: "ok"}}, &r)
	if !r.OK {
		t.Fatal(r)
	}
}
