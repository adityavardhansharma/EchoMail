package serve

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"echomail.local/helper/internal/vault"
)

const (
	imgMaxBytes     = 15 << 20
	imgMaxRedirects = 3
	imgTimeout      = 15 * time.Second
	imgConcurrency  = 6
	imgMaxAge       = 24 * time.Hour
	imgUserAgent    = "Mozilla/5.0 (EchoMail image proxy)"
)

var rasterRE = regexp.MustCompile(`^image/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$`)

var errBlockedAddr = errors.New("address not allowed")

// imageProxy fetches remote images for mail: no cookies, no referrer, raster only, SSRF-guarded at dial time.
// The whole image goes into the encrypted cache (max 15 MiB) and every requester is served from the cache file.
type imageProxy struct {
	ctx    context.Context
	store  *vault.Store
	log    *slog.Logger
	client *http.Client
	sem    chan struct{}
	mu     sync.Mutex
	flight map[string]chan struct{}
	wg     sync.WaitGroup
}

func newImageProxy(ctx context.Context, store *vault.Store, log *slog.Logger,
	lookup func(context.Context, string) ([]netip.Addr, error), blocked func(netip.Addr) bool) *imageProxy {
	if blocked == nil {
		blocked = blockedIP
	}
	dialer := &net.Dialer{
		Timeout: 10 * time.Second,
		// Runs for every address actually dialled, after DNS resolution: DNS rebinding can't slip past it.
		Control: func(network, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil || blocked(ap.Addr()) {
				return errBlockedAddr
			}
			return nil
		},
	}
	dial := dialer.DialContext
	if lookup != nil {
		dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := lookup(ctx, host)
			if err != nil {
				return nil, err
			}
			var last error = errBlockedAddr
			for _, ip := range ips {
				c, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return c, nil
				}
				last = err
			}
			return nil, last
		}
	}
	tr := &http.Transport{
		Proxy:                  nil, // a proxy would make the dial-time check meaningless
		DialContext:            dial,
		ForceAttemptHTTP2:      true,
		TLSHandshakeTimeout:    10 * time.Second,
		ResponseHeaderTimeout:  imgTimeout,
		MaxIdleConns:           12,
		MaxIdleConnsPerHost:    2,
		IdleConnTimeout:        30 * time.Second,
		MaxResponseHeaderBytes: 64 << 10,
	}
	client := &http.Client{
		Transport: tr,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > imgMaxRedirects {
				return errors.New("too many redirects")
			}
			if checkImageURL(req.URL) != nil {
				return errors.New("redirect not allowed")
			}
			req.Header.Del("Referer")
			req.Header.Del("Cookie")
			return nil
		},
	}
	return &imageProxy{ctx: ctx, store: store, log: log, client: client, sem: make(chan struct{}, imgConcurrency), flight: map[string]chan struct{}{}}
}

// blockedIP reports addresses the proxy must never dial.
func blockedIP(a netip.Addr) bool {
	if !a.IsValid() {
		return true
	}
	if a.Is4In6() {
		a = a.Unmap()
	}
	if a.IsLoopback() || a.IsPrivate() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() ||
		a.IsInterfaceLocalMulticast() || a.IsMulticast() || a.IsUnspecified() {
		return true
	}
	for _, p := range blockedPrefixes {
		if p.Contains(a) {
			return true
		}
	}
	if a.Is6() {
		b := a.As16()
		// 6to4 (2002::/16) embeds an IPv4 address: block if that one is blocked.
		if b[0] == 0x20 && b[1] == 0x02 {
			return blockedIP(netip.AddrFrom4([4]byte{b[2], b[3], b[4], b[5]}))
		}
	}
	return false
}

var blockedPrefixes = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15",
		"198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
		"::/96",          // IPv4-compatible (deprecated) and ::, ::1
		"::ffff:0:0/96",  // IPv4-mapped (also unmapped above)
		"64:ff9b::/96",   // NAT64
		"64:ff9b:1::/48", // local NAT64
		"100::/64",       // discard
		"2001::/32",      // Teredo
		"2001:db8::/32",  // documentation
		"fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
	} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

func blockedHostname(h string) bool {
	h = strings.TrimSuffix(strings.ToLower(h), ".")
	return h == "" || h == "localhost" || strings.HasSuffix(h, ".localhost") || strings.HasSuffix(h, ".local") ||
		strings.HasSuffix(h, ".internal")
}

func checkImageURL(u *url.URL) error {
	if u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("scheme")
	}
	if u.User != nil || u.Host == "" || blockedHostname(u.Hostname()) {
		return errors.New("host")
	}
	return nil
}

func (p *imageProxy) handle(w http.ResponseWriter, r *http.Request) {
	raw := r.URL.Query().Get("u")
	u, err := url.Parse(raw)
	if raw == "" || err != nil || checkImageURL(u) != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	u.Fragment = ""
	key := "img/" + u.String()
	o, err := p.store.Open(key)
	if err != nil {
		p.fetchShared(r.Context(), key, u.String())
		if o, err = p.store.Open(key); err != nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
	}
	defer o.Close()
	h := w.Header()
	h.Set("Content-Type", o.Type)
	h.Set("Content-Length", strconv.FormatInt(o.Size, 10))
	h.Set("Cache-Control", "private, max-age=86400")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	streamOut(w, o)
}

// fetchShared runs (or joins) the fetch for key and waits for it to end or ctx to be done.
// The fetch itself is not tied to the requester, so it still fills the cache if they leave.
func (p *imageProxy) fetchShared(ctx context.Context, key, remote string) {
	p.mu.Lock()
	done, ok := p.flight[key]
	if !ok {
		done = make(chan struct{})
		p.flight[key] = done
		p.wg.Add(1)
		go func() {
			defer p.wg.Done()
			if err := p.fetch(key, remote); err != nil {
				p.log.Debug("image fetch failed", "err", err)
			}
			p.mu.Lock()
			delete(p.flight, key)
			p.mu.Unlock()
			close(done)
		}()
	}
	p.mu.Unlock()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func (p *imageProxy) fetch(key, remote string) error {
	select {
	case p.sem <- struct{}{}:
	case <-p.ctx.Done():
		return p.ctx.Err()
	}
	defer func() { <-p.sem }()
	ctx, cancel := context.WithTimeout(p.ctx, imgTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, remote, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", imgUserAgent)
	req.Header.Set("Accept", "image/*")
	res, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return errors.New("upstream status " + strconv.Itoa(res.StatusCode))
	}
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(res.Header.Get("Content-Type"), ";", 2)[0]))
	if !rasterRE.MatchString(ct) {
		return errors.New("not a raster image")
	}
	if res.ContentLength > imgMaxBytes {
		return errors.New("too large")
	}
	pend, err := p.store.Create(key, vault.Info{Type: ct})
	if err != nil {
		return err
	}
	bp := copyPool.Get().(*[]byte)
	n, err := io.CopyBuffer(pend, io.LimitReader(res.Body, imgMaxBytes+1), *bp)
	copyPool.Put(bp)
	if err != nil || n > imgMaxBytes {
		pend.Abort()
		if err == nil {
			err = errors.New("too large")
		}
		return err
	}
	return pend.Commit()
}
