package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// ---------- get_attachments ----------

type fileLink struct {
	ID       string  `json:"id"`
	Filename string  `json:"filename"`
	URL      *string `json:"url"`
}

func (s *server) getAttachments(ctx context.Context, ids []string, saveTo *string, asText bool, maxChars *float64) (*mcp.CallToolResult, error) {
	raw, err := s.gw.call(ctx, "get_attachments", map[string]any{"attachmentIds": ids})
	if err != nil {
		return nil, err
	}
	if saveTo == nil && !asText {
		return text(jsonOf(raw)), nil
	}
	var r struct {
		Files []fileLink `json:"files"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, fmt.Errorf("unexpected answer from EchoMail's server for get_attachments: %v", err)
	}
	// The folder is checked (and created) once, before anything is downloaded.
	dir := ""
	if saveTo != nil {
		if dir, err = prepareSaveDir(*saveTo); err != nil {
			return nil, err
		}
	}
	max := 20_000
	if maxChars != nil {
		max = int(*maxChars)
	}
	out := make([]string, 0, len(r.Files))
	for _, f := range r.Files {
		out = append(out, s.fetchOne(ctx, f, dir, asText, max))
	}
	return text(strings.Join(out, "\n\n")), nil
}

// fetchOne downloads one attachment (under a deadline and a size cap, streamed to disk) and describes the result:
// a trusted status line keyed by attachment id, then the sender-controlled parts (file name, type, text) as untrusted.
func (s *server) fetchOne(ctx context.Context, f fileLink, dir string, asText bool, maxChars int) string {
	var status []string
	mail := []string{"filename: " + f.Filename}
	done := func() string {
		return "attachment " + f.ID + ": " + strings.Join(status, "; ") + "\n" + untrusted(strings.Join(mail, "\n"))
	}
	if f.URL == nil || *f.URL == "" {
		status = append(status, "not available")
		return done()
	}
	ctx, cancel := context.WithTimeout(ctx, s.downloadTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, *f.URL, nil)
	if err != nil {
		status = append(status, "download failed (bad link)")
		return done()
	}
	res, err := s.hc.Do(req)
	if err != nil {
		status = append(status, "download failed ("+netReason(ctx, err, s)+")")
		return done()
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		status = append(status, fmt.Sprintf("download failed (%d)", res.StatusCode))
		return done()
	}
	capMB := s.downloadMax / (1024 * 1024)
	if res.ContentLength > s.downloadMax {
		status = append(status, fmt.Sprintf("over %d MB, not downloaded", capMB))
		return done()
	}
	typ := strings.TrimSpace(strings.SplitN(res.Header.Get("Content-Type"), ";", 2)[0])
	isText := asText && (isTextType(typ) || textFileName.MatchString(f.Filename))

	// Text needs at most 3 bytes per UTF-16 unit, plus a BOM; one more tells us there is more.
	prefix := &prefixBuffer{}
	if isText {
		prefix.max = 3*maxChars + 8
	}
	if dir != "" {
		file, path, err := createUnique(dir, f.Filename)
		if err != nil {
			status = append(status, "save failed ("+err.Error()+")")
			return done()
		}
		_, err = copyCapped(io.MultiWriter(file, prefix), res.Body, s.downloadMax)
		if cerr := file.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			os.Remove(path)
			if errors.Is(err, errTooLarge) {
				status = append(status, fmt.Sprintf("over %d MB, not saved", capMB))
			} else {
				status = append(status, "download failed ("+netReason(ctx, err, s)+")")
			}
			return done()
		}
		status = append(status, "saved")
		mail = append(mail, "saved to: "+path)
	} else if isText {
		if _, err := io.Copy(prefix, io.LimitReader(res.Body, int64(prefix.max))); err != nil {
			status = append(status, "download failed ("+netReason(ctx, err, s)+")")
			return done()
		}
	}
	if !asText {
		return done()
	}
	shown := typ
	if !isText {
		if shown == "" {
			shown = "binary"
		}
		if dir != "" {
			status = append(status, "not text")
		} else {
			status = append(status, "not text; use saveTo to save it")
		}
		mail = append(mail, "type: "+shown)
		return done()
	}
	if shown == "" {
		shown = "text"
	}
	body := decodeText(prefix.buf)
	if utf16Len(body) > maxChars {
		body = utf16Prefix(body, maxChars) + "…[truncated]"
	}
	status = append(status, "text below")
	mail = append(mail, "type: "+shown, "", body)
	return done()
}

func netReason(ctx context.Context, err error, s *server) string {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return fmt.Sprintf("timed out after %d s", int(s.downloadTimeout.Seconds()))
	}
	return "network error"
}

// ---------- attach_files ----------

type uploadTarget struct {
	Target struct {
		Kind string `json:"kind"`
		URL  string `json:"url"`
		Key  string `json:"key"`
	} `json:"target"`
}

func (s *server) attachFiles(ctx context.Context, draftID string, paths []string) *mcp.CallToolResult {
	out := make([]string, 0, len(paths))
	var total int64
	failed := 0
	for _, p := range paths {
		line, size, err := s.attachOne(ctx, draftID, p, total)
		if err != nil {
			failed++
			out = append(out, p+": "+err.Error())
			continue
		}
		total += size
		out = append(out, line)
	}
	if failed == len(paths) {
		return fail(strings.Join(out, "\n"))
	}
	return text(strings.Join(out, "\n"))
}

func (s *server) attachOne(ctx context.Context, draftID, p string, used int64) (string, int64, error) {
	f, err := openForAttach(p)
	if err != nil {
		return "", 0, err
	}
	defer f.f.Close()
	if used+f.size > attachMaxBytes {
		return "", 0, fmt.Errorf("%s would take this email's attachments over 30 MB, the limit per email.", f.name)
	}
	var t uploadTarget
	if err := s.gw.callInto(ctx, "upload_target", map[string]any{"size": f.size, "contentType": f.contentType}, &t); err != nil {
		return "", 0, err
	}
	uctx, cancel := context.WithTimeout(ctx, s.uploadTimeout)
	defer cancel()
	method := http.MethodPost
	if t.Target.Kind == "r2" {
		method = http.MethodPut
	}
	// Streamed straight from the open file: no copy of the bytes in memory.
	req, err := http.NewRequestWithContext(uctx, method, t.Target.URL, io.NopCloser(io.LimitReader(f.f, f.size)))
	if err != nil {
		return "", 0, err
	}
	req.ContentLength = f.size
	req.Header.Set("Content-Type", f.contentType)
	res, err := s.hc.Do(req)
	if err != nil {
		if errors.Is(uctx.Err(), context.DeadlineExceeded) {
			return "", 0, errors.New("upload timed out")
		}
		return "", 0, errors.New("upload failed (network error)")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return "", 0, fmt.Errorf("upload failed (%d)", res.StatusCode)
	}
	var blob any
	if t.Target.Kind == "r2" {
		blob = map[string]any{"kind": "r2", "key": t.Target.Key}
	} else {
		var sr struct {
			StorageID string `json:"storageId"`
		}
		if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&sr); err != nil {
			return "", 0, fmt.Errorf("upload failed (unexpected answer: %v)", err)
		}
		blob = map[string]any{"kind": "convex", "storageId": sr.StorageID}
	}
	var r struct {
		AttachmentID string `json:"attachmentId"`
	}
	if err := s.gw.callInto(ctx, "attach_upload", map[string]any{"draftId": draftID, "blob": blob, "filename": f.name, "size": f.size, "contentType": f.contentType}, &r); err != nil {
		return "", 0, err
	}
	return fmt.Sprintf("%s: attached (%s)", f.path, r.AttachmentID), f.size, nil
}
