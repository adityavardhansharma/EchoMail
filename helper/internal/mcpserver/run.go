package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"echomail.local/helper/internal/convex"
)

type Options struct {
	DefaultConvexURL string
	Version          string // the helper's build version (logged; the MCP server reports its own protocol-facing version)
}

// Run serves MCP on stdio until the client disconnects. stdout carries the protocol, so logs go to stderr.
func Run(ctx context.Context, o Options) error {
	agentKey := strings.TrimSpace(os.Getenv("ECHOMAIL_AGENT_KEY"))
	convexURL := strings.TrimSpace(os.Getenv("ECHOMAIL_CONVEX_URL"))
	if convexURL == "" {
		convexURL = strings.TrimSpace(o.DefaultConvexURL)
	}
	convexURL = strings.TrimSuffix(convexURL, "/")
	if agentKey == "" {
		return errors.New("ECHOMAIL_AGENT_KEY is not set. Create a key in EchoMail › Settings › Agents and put it in the agent's MCP config.")
	}
	if convexURL == "" {
		return errors.New("ECHOMAIL_CONVEX_URL is not set and this build has no default.")
	}
	hc := newHTTPClient()
	// ECHOMAIL_RUN_ID groups several server processes into one session (for "undo everything this session did").
	gw := newGateway(convex.New(convexURL, hc), convexURL, agentKey, os.Getenv("ECHOMAIL_RUN_ID"))
	s := newServer(gw, hc, localZone())
	fmt.Fprintf(os.Stderr, "EchoMail MCP %s ready (run %s).\n", serverVersion, gw.runID)
	err := s.mcp.Run(ctx, &mcp.StdioTransport{})
	if err == nil || ctx.Err() != nil || errors.Is(err, io.EOF) || errors.Is(err, mcp.ErrConnectionClosed) {
		return nil
	}
	return err
}

// localZone is the IANA name of this computer's time zone (what Intl reports in Node), falling back to UTC.
func localZone() string {
	if tz, ok := os.LookupEnv("TZ"); ok {
		tz = strings.TrimPrefix(tz, ":")
		if tz == "" {
			return "UTC"
		}
		if i := strings.Index(tz, "zoneinfo/"); i >= 0 {
			return tz[i+len("zoneinfo/"):]
		}
		if _, err := time.LoadLocation(tz); err == nil {
			return tz
		}
	}
	if runtime.GOOS != "windows" {
		if p, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
			if i := strings.Index(p, "zoneinfo/"); i >= 0 {
				return p[i+len("zoneinfo/"):]
			}
		}
	}
	if n := time.Local.String(); n != "" && n != "Local" {
		return n
	}
	return "UTC"
}
