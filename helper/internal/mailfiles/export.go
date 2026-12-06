package mailfiles

// Export (beginExport/writeExport/finishExport in src/main/mailFiles.ts): an .mbox file, or a zip of .eml
// files (stored, not compressed). Bodies and attachments are opened through Deps and streamed into the file.

import (
	"archive/zip"
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
)

// ExportAttachment is one attachment of ExportItemWire. ID (optional) names it in the blob cache; without
// it URL (a short-lived signed link, today's shape) is fetched.
type ExportAttachment struct {
	ID          string `json:"id,omitempty"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	ContentID   string `json:"contentId,omitempty"`
	Inline      bool   `json:"inline"`
	URL         string `json:"url,omitempty"`
}

// ExportItemWire is what exportActions.page returns per message. HTMLID (optional) is the message id whose
// HTML body is in storage (blob kind "body"); otherwise HTMLURL, otherwise HTML.
type ExportItemWire struct {
	From        Addr               `json:"from"`
	To          []Addr             `json:"to"`
	Cc          []Addr             `json:"cc"`
	Bcc         []Addr             `json:"bcc"`
	ReplyTo     []Addr             `json:"replyTo"`
	Subject     string             `json:"subject"`
	Date        int64              `json:"date"`
	MessageID   string             `json:"messageId"`
	InReplyTo   string             `json:"inReplyTo,omitempty"`
	References  []string           `json:"references"`
	Text        string             `json:"text"`
	HTML        *string            `json:"html"`
	HTMLURL     *string            `json:"htmlUrl"`
	HTMLID      string             `json:"htmlId,omitempty"`
	Attachments []ExportAttachment `json:"attachments"`
	Keywords    []string           `json:"keywords"`
}

type exportWriter struct {
	mu     sync.Mutex
	f      *os.File
	bw     *bufio.Writer
	zw     *zip.Writer
	path   string
	format string
	n      int
	broken error
}

type exports struct {
	mu sync.Mutex
	m  map[string]*exportWriter
}

func (e *exports) begin(path, format string) (string, error) {
	if format != "mbox" && format != "zip" {
		return "", errors.New("Bad request.")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return "", err
	}
	w := &exportWriter{f: f, bw: bufio.NewWriterSize(f, 256<<10), path: path, format: format}
	if format == "zip" {
		w.zw = zip.NewWriter(w.bw)
	}
	b := make([]byte, 9)
	_, _ = rand.Read(b)
	id := hex.EncodeToString(b)
	e.mu.Lock()
	e.m[id] = w
	e.mu.Unlock()
	return id, nil
}

func (e *exports) get(id string) *exportWriter {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.m[id]
}

// opener fetches bodies and attachments for one item.
type opener struct {
	ctx     context.Context
	d       *Deps
	session string
}

func (o opener) open(kind, id, url string) (io.ReadCloser, error) {
	if id != "" && o.d.OpenBlob != nil {
		r, _, err := o.d.OpenBlob(o.ctx, o.session, kind, id)
		return r, err
	}
	if url == "" {
		return nil, errors.New("no source")
	}
	if o.d.OpenURL != nil {
		return o.d.OpenURL(o.ctx, url)
	}
	return nil, errors.New("no way to fetch " + kind)
}

func randomSeed() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// toBuildMail fetches the HTML body and opens each attachment (closers returned). A missing attachment is
// skipped, as in the TS; a missing body fails the item.
func toBuildMail(it *ExportItemWire, o opener) (buildMail, []io.Closer, error) {
	m := buildMail{From: it.From, To: it.To, Cc: it.Cc, Bcc: it.Bcc, ReplyTo: it.ReplyTo, Subject: it.Subject, Date: it.Date,
		MessageID: it.MessageID, InReplyTo: it.InReplyTo, References: it.References, Text: it.Text, HTML: it.HTML}
	if len(it.Keywords) > 0 {
		m.ExtraHeaders = [][2]string{{"X-Keywords", strings.Join(it.Keywords, ", ")}}
	}
	if it.HTMLID != "" || (it.HTMLURL != nil && *it.HTMLURL != "") {
		url := ""
		if it.HTMLURL != nil {
			url = *it.HTMLURL
		}
		r, err := o.open("body", it.HTMLID, url)
		if err != nil {
			return m, nil, fmt.Errorf("fetching the message body: %w", err)
		}
		b, err := io.ReadAll(r)
		r.Close()
		if err != nil {
			return m, nil, fmt.Errorf("fetching the message body: %w", err)
		}
		h := utf8Lossy(b)
		m.HTML = &h
	}
	var closers []io.Closer
	for _, a := range it.Attachments {
		r, err := o.open("att", a.ID, a.URL)
		if err != nil {
			if o.d.Logf != nil {
				o.d.Logf("mailfiles: export: attachment %q skipped: %v", a.Filename, err)
			}
			continue // a file missing from storage: the message is still exported
		}
		closers = append(closers, r)
		m.Attachments = append(m.Attachments, buildAttachment{Filename: a.Filename, ContentType: a.ContentType, ContentID: a.ContentID, Inline: a.Inline, Body: r})
	}
	return m, closers, nil
}

// add appends one message (writeExport for a single item).
func (w *exportWriter) add(it *ExportItemWire, o opener, seed string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.broken != nil {
		return w.broken
	}
	m, closers, err := toBuildMail(it, o)
	defer func() {
		for _, c := range closers {
			c.Close()
		}
	}()
	if err != nil {
		return err
	}
	if seed == "" {
		seed = randomSeed()
	}
	n := w.n + 1
	if w.format == "mbox" {
		if _, err := io.WriteString(w.bw, mboxFromLine(it.From.Address, it.Date)); err != nil {
			return w.fail(err)
		}
		mw := newMboxWriter(w.bw)
		if err := writeEml(mw, m, seed); err != nil {
			return w.fail(err)
		}
		if err := mw.Close(); err != nil {
			return w.fail(err)
		}
	} else {
		name, err := emlName(it.Date, it.Subject, n)
		if err != nil {
			return err
		}
		ew, err := w.zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: time.UnixMilli(it.Date).In(time.Local)})
		if err != nil {
			return w.fail(err)
		}
		if err := writeEml(ew, m, seed); err != nil {
			return w.fail(err)
		}
	}
	w.n = n
	return nil
}

// fail marks the archive unusable: part of a message was written.
func (w *exportWriter) fail(err error) error {
	w.broken = fmt.Errorf("Writing the export failed: %w", err)
	return w.broken
}

func (w *exportWriter) finish(cancel bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	var err error
	if !cancel && w.broken == nil {
		if w.zw != nil {
			err = w.zw.Close()
		}
		if err == nil {
			err = w.bw.Flush()
		}
	}
	if cerr := w.f.Close(); err == nil {
		err = cerr
	}
	if cancel {
		os.Remove(w.path)
		return nil
	}
	if err == nil {
		err = w.broken
	}
	return err
}
