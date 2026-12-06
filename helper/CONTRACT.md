# echomail-helper contract

One static Go binary (`CGO_ENABLED=0`), shipped next to the Electron app. Two modes.

## `echomail-helper mcp` (also `--mcp`)

The MCP server for AI agents, on stdio. Drop-in replacement for `src/mcp` (Node): same tool names, input
schemas, descriptions, annotations, server instructions and text output. Env: `ECHOMAIL_AGENT_KEY`,
`ECHOMAIL_CONVEX_URL` (falls back to the build-time default), `ECHOMAIL_RUN_ID`, `ECHOMAIL_FILE_ROOTS`.
Talks to Convex over the plain HTTP API: `POST {convexUrl}/api/action`
`{"path":"agent:call","args":{"agentKey","op","args","runId"},"format":"json"}` →
`{"status":"success","value":…}` or `{"status":"error","errorMessage":…}`.

## `echomail-helper serve`

Started by the Electron main process. Never shows UI, never touches Electron.

### Startup

1. Main writes ONE JSON line to the helper's stdin:
   ```json
   {"socket":"/…/helper.sock","token":"<64 hex>","cacheDir":"/…/cache","dragDir":"/…/drag",
    "stateDir":"/…/state","key":"<base64 32 bytes>","convexUrl":"https://….convex.cloud",
    "maxBlobBytes":536870912,"maxImgBytes":134217728,"storageHosts":["….r2.cloudflarestorage.com"],
    "allowLoopbackStorage":false}
   ```
   `socket` empty → listen on `127.0.0.1:0` (Windows). `storageHosts` may be empty (then any https host is
   accepted for signed storage URLs returned by Convex).
   `stateDir` is a private dir for small state files (e.g. mailfiles' `import-sources.json`); it is passed to
   extra route packages (default `cacheDir/state` when absent). `allowLoopbackStorage` is true only in
   development, where the local Convex backend returns `http://127.0.0.1:<port>/…` storage URLs: it then also
   accepts http(s) signed storage URLs on `127.0.0.1` / `localhost` / `::1`. It never affects the image proxy.
   Unknown fields are ignored. `maxBlobBytes`/`maxImgBytes` ≤ 0 fall back to 1 GiB / 256 MiB.
2. Helper replies with ONE JSON line on stdout: `{"ready":true,"network":"unix"|"tcp","addr":"…"}`.
   On failure: `{"ready":false,"error":"…"}` and exit 1. Logs go to stderr only.
3. Helper exits when stdin reaches EOF (the parent died) or on SIGTERM. The unix socket file is created with
   mode 0600 and removed on exit.

### Auth

Every request must carry `X-Echo-Token: <token>` (constant-time compare) else 401. TCP mode also rejects any
request whose `Host` is not the listen address, and any request with an `Origin` header. (403). Extra route packages
mounted by `serve` sit behind the same check.
Requests that need Convex carry `X-Echo-Session: <session token>` (the app's session; never logged).
A blob cache hit needs no session; a miss without one is 401. `blobs:blobUrls` answering `ok:false` or leaving
the id out → 404 `{"error"}`; Convex/storage failures → 502 `{"error"}`.

### Storage

Everything on disk is encrypted with `key`: AES-256-GCM in 64 KiB segments (streamable), per-file random
nonce prefix, segment index + final flag in the nonce/AAD so truncation and reordering are detected.
Writes go to a temp file then rename. A small in-memory index (rebuilt by scanning on start) tracks size and
last use for LRU eviction under `maxBlobBytes` / `maxImgBytes`.

### Endpoints (HTTP/1.1 over the socket)

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/v1/blob/{kind}/{id}` | — | The bytes, streamed. `kind` = `body` (a message id whose HTML body is in storage) or `att` (an attachment id). Header `Content-Type` from Convex, `X-Echo-Cache: hit|miss`. Cached forever (content is immutable) until evicted. 404 `{"error"}` if Convex has no such blob. |
| POST | `/v1/blob/prefetch` | `{"kind","ids":[…]}` | 202; fetches missing ones in the background (max 4 at a time). |
| GET | `/v1/img?u=<url>` | — | Remote image proxy (see below). |
| POST | `/v1/save` | `{"id","dest"}` | Streams attachment `id` to `dest` (temp + rename). `{"ok":true,"bytes":n}`. |
| POST | `/v1/drag` | `{"id","filename"}` | Writes attachment to `dragDir/<random>/<safe filename>`, returns `{"path"}`. Keeps ≤50, sweeps on start. |
| GET | `/v1/kv/{ns}` | — | `{"keys":[{"key","size","mtime"}]}`. With `?values=1`: `{"entries":[{"key","mtime","value"}]}`, every value (UTF-8 text) in one response, capped at 256 MiB. |
| GET/PUT/DELETE | `/v1/kv/{ns}/{key}` | raw bytes (PUT) | Encrypted key-value store (offline mode). GET 404 when missing. `ns`,`key` match `^[A-Za-z0-9._:-]{1,200}$`. |
| DELETE | `/v1/kv/{ns}` | — | Clears a namespace. |
| DELETE | `/v1/cache` | — | Wipes blobs, images and kv (sign out). |
| GET | `/v1/stats` | — | `{"blobBytes","blobCount","imgBytes","imgCount","kvBytes","kvCount"}` |
| POST | `/v1/import/open` | `{"paths":[…]}` | Same as `pickImport`'s source, minus the dialog. |
| POST | `/v1/import/read` | `{"handle","offset"}` | Same `ImportChunk` as `readImport`. |
| POST | `/v1/export/begin` | `{"path","format"}` | `{"id"}` |
| POST | `/v1/export/item` | `{"id","item":ExportItemWire}` | Downloads the item's attachments (via the blob cache) and appends it. |
| POST | `/v1/export/finish` | `{"id"}` | `{"ok":true,"path","count"}` |

### Convex calls made by `serve`

Concurrent misses are batched: ids requested within 3 ms of each other (up to 50, same session and kind) share one
`POST {convexUrl}/api/action` with path `blobs:blobUrls`, args
`{"sessionToken","items":[{"kind":"body"|"att","id"}]}` → value
`{"ok":true,"urls":{"<id>":{"url","contentType","size"}}}` or `{"ok":false,"error"}`. URLs are short-lived
signed storage links: fetch them right away, never cache the URL.

### Image proxy rules (same as `src/main/imageProxy.ts` today, plus a real SSRF guard)

http/https only; max 3 redirects, each re-checked; 15 s total timeout; the dialer refuses loopback,
private, link-local, CGNAT, multicast and unspecified addresses (checked on the IP actually dialled, so DNS
rebinding can't slip through); no cookies, no referrer, `User-Agent: Mozilla/5.0 (EchoMail image proxy)`,
`Accept: image/*`; only raster types `image/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd.microsoft.icon)`; max
15 MiB (abort past it); at most 6 upstream fetches at once; identical concurrent requests share one fetch.
Response headers: `Content-Type`, `Cache-Control: private, max-age=86400`, `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox`. Cached (encrypted) for 24 h. Failures → 404, empty body.
