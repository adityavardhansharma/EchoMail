// echomail-helper: EchoMail's native sidecar.
//
//	echomail-helper mcp     MCP server on stdio for AI agents (also: --mcp)
//	echomail-helper serve   local blob cache, image proxy, downloads, offline store and mail files for the desktop app
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"echomail.local/helper/internal/mcpserver"
	"echomail.local/helper/internal/serve"
)

// Set at build time: -ldflags "-X main.defaultConvexURL=https://… -X main.version=x.y.z".
var (
	defaultConvexURL = ""
	version          = "dev"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	mode := ""
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	var err error
	switch mode {
	case "mcp", "--mcp":
		err = mcpserver.Run(ctx, mcpserver.Options{DefaultConvexURL: defaultConvexURL, Version: version})
	case "serve":
		err = serve.Run(ctx, serve.Options{Version: version})
	case "version", "--version":
		fmt.Println(version)
	default:
		fmt.Fprintln(os.Stderr, "usage: echomail-helper mcp | serve | version")
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}
