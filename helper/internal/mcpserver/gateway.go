package mcpserver

// The only way the MCP server reaches EchoMail: one Convex action, `agent:call`, with the agent key.
// Permissions, limits, the activity log and undo all live behind it in Convex.

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"echomail.local/helper/internal/convex"
)

// ActionCaller is the slice of the Convex HTTP API the server needs: run one action and decode its value into out.
// *convex.Client satisfies it; tests use a fake Convex HTTP server behind the same client.
type ActionCaller interface {
	Action(ctx context.Context, path string, args any, out any) error
}

// gatewayError is an error the agent should read as-is (Convex's own message, or a connection hint).
type gatewayError struct{ msg string }

func (e *gatewayError) Error() string { return e.msg }

type gateway struct {
	caller    ActionCaller
	convexURL string
	agentKey  string
	runID     string
}

func newGateway(caller ActionCaller, convexURL, agentKey, runID string) *gateway {
	runID = strings.TrimSpace(runID)
	if u := utf16Prefix(runID, 100); u != "" {
		runID = u
	} else {
		runID = randomUUID()
	}
	return &gateway{caller: caller, convexURL: convexURL, agentKey: agentKey, runID: runID}
}

// call runs one agent op and returns its `data` as raw JSON (key order preserved).
func (g *gateway) call(ctx context.Context, op string, args any) (json.RawMessage, error) {
	if args == nil {
		args = struct{}{}
	}
	var r struct {
		OK    bool            `json:"ok"`
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
	}
	err := g.caller.Action(ctx, "agent:call", map[string]any{"agentKey": g.agentKey, "op": op, "args": args, "runId": g.runID}, &r)
	if err != nil {
		if isNetworkError(err) {
			return nil, &gatewayError{fmt.Sprintf("Can't reach EchoMail's server at %s. Check the connection or ECHOMAIL_CONVEX_URL.", g.convexURL)}
		}
		m := err.Error()
		if ce, ok := convex.AsError(err); ok {
			m = ce.Message
		}
		if i := strings.IndexByte(m, '\n'); i >= 0 {
			m = m[:i]
		}
		return nil, &gatewayError{m}
	}
	if !r.OK {
		return nil, &gatewayError{r.Error}
	}
	return r.Data, nil
}

// callInto runs an op and decodes its data into out.
func (g *gateway) callInto(ctx context.Context, op string, args any, out any) error {
	raw, err := g.call(ctx, op, args)
	if err != nil {
		return err
	}
	if len(raw) == 0 {
		raw = json.RawMessage("null")
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("unexpected answer from EchoMail's server for %s: %v", op, err)
	}
	return nil
}

func isNetworkError(err error) bool {
	if errors.Is(err, context.Canceled) {
		return false
	}
	var ue *url.Error
	if errors.As(err, &ue) {
		return true
	}
	var ne net.Error
	return errors.As(err, &ne)
}

func randomUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// newHTTPClient is the one long-lived client for Convex, uploads and downloads (keep-alive, no global timeout:
// each request carries its own deadline).
func newHTTPClient() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.MaxIdleConns = 16
	t.MaxIdleConnsPerHost = 4
	t.IdleConnTimeout = 90 * time.Second
	return &http.Client{Transport: t}
}
