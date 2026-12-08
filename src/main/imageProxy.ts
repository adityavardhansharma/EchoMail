// Remote images in mail load only when the person asks, and then through this proxy:
// no cookies, no referrer, a generic user agent, raster images only.
import { protocol } from "electron";
import { helperRequest, isHelperRunning, toResponse } from "./helper";
import { sessionToken } from "./sessionStore";
import { readCapped, safeFetch, type LookupFn } from "../../convex/lib/safeFetch";

export const IMAGE_SCHEME = "echoimg";
/** echoblob://att/<attachmentId> and echoblob://body/<messageId>: immutable mail content from the local cache. */
export const BLOB_SCHEME = "echoblob";
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_CONCURRENT = 6;
const RASTER = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false } },
    { scheme: BLOB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

/** echoimg://proxy/?u=<encoded remote url> → the image, or a 404. */
export function remoteFrom(requestUrl: string): string | null {
  try {
    const raw = new URL(requestUrl).searchParams.get("u");
    if (!raw) return null;
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function createSemaphore(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export function createImageProxyHandler(fetchImpl: typeof fetch, lookupImpl?: LookupFn) {
  const limit = createSemaphore(MAX_CONCURRENT);
  // Single-flight deduplication: identical concurrent newsletter images share one upstream fetch.
  const inflight = new Map<string, Promise<{ type: string; bytes: Uint8Array } | null>>();
  return async (req: { url: string; signal?: AbortSignal }): Promise<Response> => {
    const remote = remoteFrom(req.url);
    if (!remote) return new Response(null, { status: 404 });
    let p = inflight.get(remote);
    if (!p) {
      p = limit(async () => {
        try {
          const res = await safeFetch(
            remote,
            {
              credentials: "omit",
              referrerPolicy: "no-referrer",
              headers: { "User-Agent": "Mozilla/5.0 (EchoMail image proxy)", Accept: "image/*" },
              allowHttp: true,
              maxRedirects: 3,
              timeoutMs: 15_000,
            },
            fetchImpl,
            lookupImpl,
          );
          const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
          if (!res.ok || !RASTER.test(type)) return null;
          const bytes = await readCapped(res, MAX_BYTES);
          return { type, bytes };
        } catch {
          return null;
        }
      }).finally(() => {
        inflight.delete(remote);
      });
      inflight.set(remote, p);
    }
    const result = await p;
    if (!result) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(result.bytes), {
      headers: {
        "Content-Type": result.type,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  };
}

/** echoblob://<kind>/<id> → { kind, id }, or null. */
export function blobFrom(requestUrl: string): { kind: "att" | "body"; id: string } | null {
  try {
    const u = new URL(requestUrl);
    const kind = u.hostname;
    const id = u.pathname.replace(/^\//, "");
    if ((kind === "att" || kind === "body") && /^[A-Za-z0-9_-]{8,64}$/.test(id)) return { kind, id };
  } catch {
    /* fall through */
  }
  return null;
}

export function handleImageScheme(): void {
  // Uses Node's built-in fetch (no extra Chromium StoragePartition, no eager Go helper spawn).
  // Chromium's own bounded 50 MiB HTTP disk cache absorbs repeat opens via Cache-Control: max-age=86400.
  const inProcess = createImageProxyHandler((u, i) => fetch(u as string, i as RequestInit));
  protocol.handle(IMAGE_SCHEME, async (req) => {
    const remote = remoteFrom(req.url);
    if (!remote) return new Response(null, { status: 404 });
    // If the helper is already running, reuse it; otherwise handle directly in Main without spawning a daemon.
    if (isHelperRunning()) {
      const r = await helperRequest("GET", `/v1/img?u=${encodeURIComponent(remote)}`, { signal: req.signal });
      if (!r && req.signal?.aborted) return new Response(null, { status: 499 });
      if (r) return toResponse(r);
    }
    return inProcess(req);
  });
  protocol.handle(BLOB_SCHEME, async (req) => {
    const b = blobFrom(req.url);
    if (!b) return new Response(null, { status: 404 });
    const r = await helperRequest("GET", `/v1/blob/${b.kind}/${b.id}`, { session: sessionToken(), signal: req.signal });
    if (!r && req.signal?.aborted) return new Response(null, { status: 499 });
    if (!r) return new Response(null, { status: 503 });
    // Only mark successful 200 responses immutable; never cache 401/404/502 errors for a year!
    const extra: Record<string, string> =
      r.status === 200
        ? { "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" }
        : { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    return toResponse(r, extra);
  });
}
