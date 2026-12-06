package serve

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
)

// Config is the JSON line the Electron main process writes to stdin. Unknown fields are ignored.
type Config struct {
	Socket               string   `json:"socket"`
	Token                string   `json:"token"`
	CacheDir             string   `json:"cacheDir"`
	DragDir              string   `json:"dragDir"`
	StateDir             string   `json:"stateDir"`
	Key                  string   `json:"key"`
	ConvexURL            string   `json:"convexUrl"`
	MaxBlobBytes         int64    `json:"maxBlobBytes"`
	MaxImgBytes          int64    `json:"maxImgBytes"`
	StorageHosts         []string `json:"storageHosts"`
	AllowLoopbackStorage bool     `json:"allowLoopbackStorage"`
}

const (
	defaultMaxBlob = 1 << 30
	defaultMaxImg  = 256 << 20
)

func parseConfig(line []byte) (Config, []byte, error) {
	var c Config
	if err := json.Unmarshal(line, &c); err != nil {
		return c, nil, fmt.Errorf("bad config: %v", err)
	}
	if len(c.Token) != 64 {
		return c, nil, errors.New("bad config: token must be 64 hex chars")
	}
	if _, err := hex.DecodeString(c.Token); err != nil {
		return c, nil, errors.New("bad config: token must be 64 hex chars")
	}
	key, err := base64.StdEncoding.DecodeString(c.Key)
	if err != nil {
		key, err = base64.RawStdEncoding.DecodeString(c.Key)
	}
	if err != nil || len(key) != 32 {
		return c, nil, errors.New("bad config: key must be 32 bytes of base64")
	}
	for name, p := range map[string]string{"cacheDir": c.CacheDir, "dragDir": c.DragDir} {
		if p == "" || !filepath.IsAbs(p) {
			return c, nil, fmt.Errorf("bad config: %s must be an absolute path", name)
		}
	}
	if c.StateDir != "" && !filepath.IsAbs(c.StateDir) {
		return c, nil, errors.New("bad config: stateDir must be an absolute path")
	}
	if c.StateDir == "" {
		c.StateDir = filepath.Join(c.CacheDir, "state")
	}
	u, err := url.Parse(c.ConvexURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return c, nil, errors.New("bad config: convexUrl must be an http(s) URL")
	}
	c.ConvexURL = strings.TrimRight(c.ConvexURL, "/")
	if c.MaxBlobBytes <= 0 {
		c.MaxBlobBytes = defaultMaxBlob
	}
	if c.MaxImgBytes <= 0 {
		c.MaxImgBytes = defaultMaxImg
	}
	hosts := c.StorageHosts[:0]
	for _, h := range c.StorageHosts {
		h = strings.Trim(strings.ToLower(strings.TrimSpace(h)), ".")
		if h != "" {
			hosts = append(hosts, h)
		}
	}
	c.StorageHosts = hosts
	return c, key, nil
}

// public returns a copy without secrets.
func (c Config) public() Config {
	c.Token, c.Key = "", ""
	c.StorageHosts = append([]string(nil), c.StorageHosts...)
	return c
}
