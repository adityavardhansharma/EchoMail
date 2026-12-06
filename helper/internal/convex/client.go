// Package convex is a tiny client for Convex's plain HTTP API
// (POST {base}/api/query|mutation|action with the {status,value,errorMessage} envelope).
package convex

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// maxResponse bounds how much of a response body is read.
const maxResponse = 64 << 20

// Client calls functions on one Convex deployment. Safe for concurrent use.
type Client struct {
	base string
	hc   *http.Client
}

// New returns a client for baseURL (e.g. https://x.convex.cloud). A nil httpClient means http.DefaultClient.
func New(baseURL string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{base: strings.TrimRight(baseURL, "/"), hc: httpClient}
}

// Error is returned when Convex answers with an error envelope, or with something that is not an envelope.
type Error struct {
	Kind    string          // "query", "mutation" or "action"
	Path    string          // function path, e.g. "files:blobUrls"
	Status  int             // HTTP status code
	Message string          // errorMessage from Convex (or a description of the bad response)
	Data    json.RawMessage // errorData (ConvexError payload), if any
}

func (e *Error) Error() string {
	return fmt.Sprintf("convex %s %s: %s", e.Kind, e.Path, e.Message)
}

// Query runs a query function and decodes its value into out (which may be nil).
func (c *Client) Query(ctx context.Context, path string, args any, out any) error {
	return c.call(ctx, "query", path, args, out)
}

// Mutation runs a mutation function and decodes its value into out (which may be nil).
func (c *Client) Mutation(ctx context.Context, path string, args any, out any) error {
	return c.call(ctx, "mutation", path, args, out)
}

// Action runs an action function and decodes its value into out (which may be nil).
func (c *Client) Action(ctx context.Context, path string, args any, out any) error {
	return c.call(ctx, "action", path, args, out)
}

type envelope struct {
	Status       string          `json:"status"`
	Value        json.RawMessage `json:"value"`
	ErrorMessage string          `json:"errorMessage"`
	ErrorData    json.RawMessage `json:"errorData"`
}

func (c *Client) call(ctx context.Context, kind, path string, args any, out any) error {
	if args == nil {
		args = struct{}{}
	}
	body, err := json.Marshal(map[string]any{"path": path, "args": args, "format": "json"})
	if err != nil {
		return fmt.Errorf("convex %s %s: encode args: %w", kind, path, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/api/"+kind, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("convex %s %s: %w", kind, path, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	res, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("convex %s %s: %w", kind, path, err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil {
		return fmt.Errorf("convex %s %s: read response: %w", kind, path, err)
	}
	if len(raw) > maxResponse {
		return &Error{Kind: kind, Path: path, Status: res.StatusCode, Message: "response too large"}
	}
	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil || env.Status == "" {
		return &Error{Kind: kind, Path: path, Status: res.StatusCode, Message: badResponse(res.StatusCode, raw)}
	}
	switch env.Status {
	case "success":
		if out == nil || len(env.Value) == 0 {
			return nil
		}
		if err := json.Unmarshal(env.Value, out); err != nil {
			return fmt.Errorf("convex %s %s: decode value: %w", kind, path, err)
		}
		return nil
	case "error":
		msg := env.ErrorMessage
		if msg == "" {
			msg = "unknown error"
		}
		return &Error{Kind: kind, Path: path, Status: res.StatusCode, Message: msg, Data: env.ErrorData}
	default:
		return &Error{Kind: kind, Path: path, Status: res.StatusCode, Message: "unexpected status " + env.Status}
	}
}

func badResponse(status int, raw []byte) string {
	snip := strings.TrimSpace(string(raw))
	if len(snip) > 200 {
		snip = snip[:200]
	}
	if snip == "" {
		return fmt.Sprintf("HTTP %d", status)
	}
	return fmt.Sprintf("HTTP %d: %s", status, snip)
}

// AsError unwraps err to a *Error, if it is one.
func AsError(err error) (*Error, bool) {
	var e *Error
	ok := errors.As(err, &e)
	return e, ok
}
