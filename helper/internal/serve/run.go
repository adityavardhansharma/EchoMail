// Package serve is the `echomail-helper serve` mode: an authenticated local HTTP server (unix socket, or
// loopback TCP on Windows) with an encrypted blob cache, a remote image proxy, attachment save/drag, and an
// encrypted key-value store. See helper/CONTRACT.md.
package serve

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"time"
)

// Options configures Run. Zero values use the process's stdin/stdout/stderr.
type Options struct {
	Version string
	// Extra registers additional routes (e.g. the mailfiles package) on the authenticated mux.
	Extra []Extra
	// Stdin/Stdout carry the startup handshake; Logger gets the logs (stderr by default).
	Stdin  io.Reader
	Stdout io.Writer
	Logger *slog.Logger

	// Test seams.
	storageClient *http.Client
	imgLookup     func(ctx context.Context, host string) ([]netip.Addr, error)
	imgBlocked    func(netip.Addr) bool
}

type readyLine struct {
	Ready   bool   `json:"ready"`
	Network string `json:"network,omitempty"`
	Addr    string `json:"addr,omitempty"`
	Error   string `json:"error,omitempty"`
}

// Run reads the config line from stdin, starts serving, prints the ready line, and serves until ctx is
// cancelled or stdin reaches EOF. The unix socket file is removed on return.
func Run(ctx context.Context, o Options) error {
	stdin, stdout := o.Stdin, o.Stdout
	if stdin == nil {
		stdin = os.Stdin
	}
	if stdout == nil {
		stdout = os.Stdout
	}
	log := o.Logger
	if log == nil {
		log = slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	}
	fail := func(err error) error {
		writeLine(stdout, readyLine{Ready: false, Error: err.Error()})
		return err
	}

	br := bufio.NewReaderSize(stdin, 4096)
	line, err := readLine(br, 64<<10)
	if err != nil {
		return fail(fmt.Errorf("read config: %w", err))
	}
	cfg, key, err := parseConfig(line)
	if err != nil {
		return fail(err)
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s, err := newServer(ctx, cfg, key, log, o)
	clear(key)
	if err != nil {
		return fail(err)
	}

	var ln net.Listener
	network := "unix"
	if cfg.Socket == "" {
		network = "tcp"
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	} else {
		ln, err = listenUnix(cfg.Socket)
	}
	if err != nil {
		return fail(fmt.Errorf("listen: %w", err))
	}
	addr := ln.Addr().String()
	if network == "unix" {
		addr = cfg.Socket
		defer os.Remove(cfg.Socket)
	}
	s.network, s.addr = network, addr

	hs := &http.Server{
		Handler:           s.handler(o.Extra),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	served := make(chan error, 1)
	go func() { served <- hs.Serve(ln) }()

	if err := writeLine(stdout, readyLine{Ready: true, Network: network, Addr: addr}); err != nil {
		cancel()
	}
	log.Info("serve ready", "network", network, "version", o.Version)

	// The parent holds our stdin open; EOF means it is gone.
	go func() {
		io.Copy(io.Discard, br)
		cancel()
	}()

	select {
	case <-ctx.Done():
	case err = <-served:
		cancel()
	}
	shutCtx, done := context.WithTimeout(context.Background(), 3*time.Second)
	defer done()
	if serr := hs.Shutdown(shutCtx); serr != nil {
		hs.Close()
	}
	s.wait()
	log.Info("serve stopped")
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func readLine(br *bufio.Reader, max int) ([]byte, error) {
	var buf []byte
	for {
		chunk, err := br.ReadSlice('\n')
		buf = append(buf, chunk...)
		if len(buf) > max {
			return nil, errors.New("config line too long")
		}
		if err == nil {
			return bytes.TrimSpace(buf), nil
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err == io.EOF && len(bytes.TrimSpace(buf)) > 0 {
			return bytes.TrimSpace(buf), nil
		}
		return nil, err
	}
}

func writeLine(w io.Writer, v any) error {
	b, _ := json.Marshal(v)
	_, err := w.Write(append(b, '\n'))
	return err
}
