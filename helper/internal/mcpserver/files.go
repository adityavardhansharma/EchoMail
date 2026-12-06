package mcpserver

// Local files: attaching from disk and saving attachments to disk.
// An agent can be steered by text inside an email, so paths are checked: no hidden files or folders (keys, tokens,
// configs), regular files only, symlinks resolved first, and, when ECHOMAIL_FILE_ROOTS is set, only inside those
// folders. Checks happen before anything is created. Saving never overwrites anything.

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const (
	attachMaxBytes   = 30 * 1024 * 1024  // per attach_files call (one email)
	downloadMaxBytes = 100 * 1024 * 1024 // per attachment fetched by get_attachments
)

var types = map[string]string{
	".pdf":  "application/pdf",
	".txt":  "text/plain",
	".md":   "text/markdown",
	".csv":  "text/csv",
	".json": "application/json",
	".html": "text/html",
	".htm":  "text/html",
	".xml":  "application/xml",
	".ics":  "text/calendar",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".svg":  "image/svg+xml",
	".zip":  "application/zip",
	".doc":  "application/msword",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".xls":  "application/vnd.ms-excel",
	".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	".ppt":  "application/vnd.ms-powerpoint",
	".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	".mp3":  "audio/mpeg",
	".mp4":  "video/mp4",
	".mov":  "video/quicktime",
}

func contentTypeOf(path string) string {
	if t, ok := types[strings.ToLower(filepath.Ext(path))]; ok {
		return t
	}
	return "application/octet-stream"
}

var (
	textType     = regexp.MustCompile(`(?i)^text/|^application/(json|xml|csv)|\+xml$|\+json$`)
	textFileName = regexp.MustCompile(`(?i)\.(txt|md|csv|json|ics|xml|html?|log|tsv|eml)$`)
)

func isTextType(t string) bool { return textType.MatchString(t) }

func homeDir() string {
	h, err := os.UserHomeDir()
	if err != nil {
		return string(filepath.Separator)
	}
	return h
}

func expand(p string) (string, error) {
	s := strings.TrimFunc(p, isJSSpace)
	if s == "~" {
		return homeDir(), nil
	}
	if strings.HasPrefix(s, "~/") {
		return filepath.Join(homeDir(), s[2:]), nil
	}
	if !filepath.IsAbs(s) {
		return "", fmt.Errorf("Use an absolute path (or ~/…): %s", p)
	}
	return filepath.Clean(s), nil
}

// roots are the folders ECHOMAIL_FILE_ROOTS allows, or nil when it isn't set (read each time, like the Node server).
func roots() ([]string, error) {
	raw := os.Getenv("ECHOMAIL_FILE_ROOTS")
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	sep := ":"
	if runtime.GOOS == "windows" {
		sep = ";"
	}
	var out []string
	for _, r := range strings.Split(raw, sep) {
		r = strings.TrimSpace(r)
		if r == "" {
			continue
		}
		abs, err := expand(r)
		if err != nil {
			return nil, err
		}
		if real, err := filepath.EvalSymlinks(abs); err == nil {
			abs = real
		}
		out = append(out, abs)
	}
	return out, nil
}

func hiddenPart(path string) string {
	for _, part := range strings.Split(path, string(filepath.Separator)) {
		if strings.HasPrefix(part, ".") && part != "." && part != ".." {
			return part
		}
	}
	return ""
}

func checkAllowed(real, verb string) error {
	if h := hiddenPart(real); h != "" {
		return fmt.Errorf("Won't %s inside hidden folders or hidden files (%s). Move the file somewhere visible first.", verb, h)
	}
	allowed, err := roots()
	if err != nil {
		return err
	}
	if allowed == nil {
		return nil
	}
	for _, root := range allowed {
		rel, err := filepath.Rel(root, real)
		if err != nil {
			continue
		}
		if rel == "." || (!strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)) {
			return nil
		}
	}
	return fmt.Errorf("%s is outside the folders allowed by ECHOMAIL_FILE_ROOTS.", real)
}

type attachFile struct {
	name        string
	path        string
	contentType string
	size        int64
	f           *os.File
}

// openForAttach checks a file the agent wants to attach and opens it for streaming. The caller closes f.
// It doesn't read the file; the per-call size budget is the caller's.
func openForAttach(p string) (*attachFile, error) {
	abs, err := expand(p)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(abs); err != nil {
		return nil, fmt.Errorf("No file at %s.", abs)
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, err
	}
	if real, err = filepath.Abs(real); err != nil {
		return nil, err
	}
	if err := checkAllowed(real, "attach files"); err != nil {
		return nil, err
	}
	st, err := os.Stat(real)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s isn't a regular file.", real)
	}
	if st.Size() == 0 {
		return nil, fmt.Errorf("%s is empty.", real)
	}
	name := filepath.Base(real)
	if st.Size() > attachMaxBytes {
		return nil, fmt.Errorf("%s is over 30 MB, the limit per email.", name)
	}
	f, err := os.Open(real)
	if err != nil {
		return nil, err
	}
	// The same file we checked, still a regular file (not swapped between the check and the open).
	fst, err := f.Stat()
	if err != nil || !os.SameFile(st, fst) || !fst.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("%s changed while it was being attached.", real)
	}
	return &attachFile{name: name, path: real, contentType: contentTypeOf(real), size: fst.Size(), f: f}, nil
}

var unsafeChars = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f]`)
var leadingDots = regexp.MustCompile(`^\.+`)

func safeName(name string) string {
	s := unsafeChars.ReplaceAllString(name, "_")
	s = leadingDots.ReplaceAllString(s, "_")
	s = utf16Prefix(s, 200)
	if s == "" {
		return "file"
	}
	return s
}

// resolveExisting resolves symlinks in the longest existing prefix of abs and appends the rest, so a folder can be
// checked before it is created.
func resolveExisting(abs string) (string, error) { return resolveExistingDepth(abs, 0) }

func resolveExistingDepth(abs string, depth int) (string, error) {
	cur := abs
	var rest []string
	for {
		if real, err := filepath.EvalSymlinks(cur); err == nil {
			parts := append([]string{real}, rest...)
			return filepath.Join(parts...), nil
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		// A dangling symlink: follow where it points, since creating the folder would create its target.
		if st, err := os.Lstat(cur); err == nil && st.Mode()&fs.ModeSymlink != 0 && depth < 40 {
			dest, err := os.Readlink(cur)
			if err != nil {
				return "", err
			}
			if !filepath.IsAbs(dest) {
				dest = filepath.Join(filepath.Dir(cur), dest)
			}
			real, err := resolveExistingDepth(filepath.Clean(dest), depth+1)
			if err != nil {
				return "", err
			}
			return filepath.Join(append([]string{real}, rest...)...), nil
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		rest = append([]string{filepath.Base(cur)}, rest...)
		cur = parent
	}
}

// prepareSaveDir checks the folder against the rules, then creates it, then checks the real folder again.
func prepareSaveDir(dir string) (string, error) {
	absDir, err := expand(dir)
	if err != nil {
		return "", err
	}
	planned, err := resolveExisting(absDir)
	if err != nil {
		return "", err
	}
	if err := checkAllowed(planned, "save files"); err != nil {
		return "", err
	}
	if err := os.MkdirAll(absDir, 0o777); err != nil {
		return "", err
	}
	realDir, err := filepath.EvalSymlinks(absDir)
	if err != nil {
		return "", err
	}
	if err := checkAllowed(realDir, "save files"); err != nil {
		return "", err
	}
	return realDir, nil
}

// createUnique opens a new file in realDir under filename, or "name (2).ext", … if taken. Never overwrites.
func createUnique(realDir, filename string) (*os.File, string, error) {
	name := safeName(filename)
	ext := filepath.Ext(name)
	stem := name[:len(name)-len(ext)]
	target := filepath.Join(realDir, name)
	for i := 2; ; i++ {
		f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if err == nil {
			return f, target, nil
		}
		if !errors.Is(err, fs.ErrExist) || i > 10000 {
			return nil, "", err
		}
		target = filepath.Join(realDir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
	}
}

var errTooLarge = errors.New("too large")

// copyCapped copies at most max bytes; more than that is errTooLarge.
func copyCapped(dst io.Writer, src io.Reader, max int64) (int64, error) {
	n, err := io.Copy(dst, io.LimitReader(src, max+1))
	if err != nil {
		return n, err
	}
	if n > max {
		return n, errTooLarge
	}
	return n, nil
}

// prefixBuffer keeps the first max bytes written to it and discards the rest.
type prefixBuffer struct {
	buf []byte
	max int
}

func (p *prefixBuffer) Write(b []byte) (int, error) {
	if room := p.max - len(p.buf); room > 0 {
		if len(b) < room {
			room = len(b)
		}
		p.buf = append(p.buf, b[:room]...)
	}
	return len(b), nil
}
