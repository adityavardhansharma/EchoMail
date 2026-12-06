package convex

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestActionSuccess(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/action" {
			t.Errorf("got %s %s", r.Method, r.URL.Path)
		}
		var body struct {
			Path   string         `json:"path"`
			Args   map[string]any `json:"args"`
			Format string         `json:"format"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Path != "m:f" || body.Format != "json" || body.Args["x"] != float64(1) {
			t.Errorf("body %+v", body)
		}
		io.WriteString(w, `{"status":"success","value":{"n":42},"logLines":[]}`)
	}))
	defer ts.Close()
	var out struct{ N int }
	if err := New(ts.URL+"/", nil).Action(context.Background(), "m:f", map[string]int{"x": 1}, &out); err != nil {
		t.Fatal(err)
	}
	if out.N != 42 {
		t.Fatalf("got %d", out.N)
	}
}

func TestKinds(t *testing.T) {
	var seen []string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.Path)
		io.WriteString(w, `{"status":"success","value":null}`)
	}))
	defer ts.Close()
	c := New(ts.URL, ts.Client())
	ctx := context.Background()
	if err := c.Query(ctx, "a:b", nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := c.Mutation(ctx, "a:b", nil, nil); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || seen[0] != "/api/query" || seen[1] != "/api/mutation" {
		t.Fatal(seen)
	}
}

func TestErrorEnvelope(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(400)
		io.WriteString(w, `{"status":"error","errorMessage":"Uncaught ConvexError: nope","errorData":{"code":"X"}}`)
	}))
	defer ts.Close()
	err := New(ts.URL, nil).Action(context.Background(), "a:b", nil, nil)
	ce, ok := AsError(err)
	if !ok {
		t.Fatalf("got %v", err)
	}
	if ce.Status != 400 || ce.Message != "Uncaught ConvexError: nope" || string(ce.Data) != `{"code":"X"}` || ce.Path != "a:b" || ce.Kind != "action" {
		t.Fatalf("%+v", ce)
	}
}

func TestNonEnvelope(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(502)
		io.WriteString(w, "bad gateway")
	}))
	defer ts.Close()
	err := New(ts.URL, nil).Query(context.Background(), "a:b", nil, nil)
	var ce *Error
	if !errors.As(err, &ce) || ce.Status != 502 || ce.Message != "HTTP 502: bad gateway" {
		t.Fatalf("%v", err)
	}
}

func TestTransportError(t *testing.T) {
	ts := httptest.NewServer(http.NotFoundHandler())
	ts.Close()
	err := New(ts.URL, nil).Query(context.Background(), "a:b", nil, nil)
	if err == nil {
		t.Fatal("expected error")
	}
	if _, ok := AsError(err); ok {
		t.Fatal("transport error should not be *Error")
	}
}
