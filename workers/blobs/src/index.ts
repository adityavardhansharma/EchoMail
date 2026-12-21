// Cloudflare Worker in front of EchoMail's private R2 bucket.
//
// Designed for Cloudflare Workers Free Tier (<0.5 ms CPU per request, streaming R2 binding, 0 compression CPU):
// - GET  /b/<key>?exp=&sig=[&dl=1][&fn=]  Verify HMAC → Edge Cache (canonical key) → R2 binding stream
// - GET  /i?p=&exp=&sig=&u=               Verify HMAC → a message's remote image, fetched for the phone (images.ts)
// - PUT  /u/<key>?exp=&max=&ct=&sig=      Verify HMAC → streaming size cap → R2 put → signed upload receipt
// - POST /admin/delete                    Bearer secret → batch R2 delete (up to 1,000 keys/request)
//
// Security:
// - Every GET/PUT requires a valid, unexpired HMAC-SHA256 signature from Convex (EDGE_BLOB_SECRET).
// - Edge Cache keys are only consulted AFTER HMAC verification succeeds.
// - Responses carry strict nosniff + sandbox CSP headers and never accept or set cookies.

import { fetchImage, shrink, type ImagesBinding } from "./images";

interface R2HTTPMetadata {
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  cacheControl?: string;
}

interface R2Object {
  key: string;
  size: number;
  etag: string;
  httpMetadata?: R2HTTPMetadata;
  writeHttpMetadata(headers: Headers): void;
}

interface R2ObjectBody extends R2Object {
  body: ReadableStream;
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | string, options?: { httpMetadata?: R2HTTPMetadata }): Promise<R2Object>;
  delete(keys: string | string[]): Promise<void>;
}

interface Env {
  BUCKET: R2Bucket;
  EDGE_BLOB_SECRET: string;
  /** Optional: resizes proxied images (images.ts). */
  IMAGES?: ImagesBinding;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const enc = new TextEncoder();
const MAX_CACHEABLE_BYTES = 5 * 1024 * 1024; // avoid buffering >5 MiB in Worker isolate RAM for cache.put
const RECEIPT_TTL_SEC = 600;
const DELETE_CHUNK = 1000;

let cachedSecret = "";
let cachedKey: Promise<CryptoKey> | null = null;

function hmacKey(secret: string): Promise<CryptoKey> {
  if (!cachedKey || cachedSecret !== secret) {
    cachedSecret = secret;
    cachedKey = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  }
  return cachedKey;
}

function toB64Url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(secret: string, payload: string): Promise<string> {
  const key = await hmacKey(secret);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return toB64Url(mac);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
}

function decodeKey(rawPath: string): string | null {
  if (!rawPath) return null;
  const parts = rawPath.split("/");
  const decoded: string[] = [];
  for (const part of parts) {
    if (!part) return null;
    let d: string;
    try {
      d = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!d || d === "." || d === ".." || d.includes("/") || d.includes("\\")) return null;
    decoded.push(d);
  }
  return decoded.join("/");
}

function contentDisposition(filename: string, download: boolean): string {
  const safe = filename.replace(/["\\\r\n]/g, "_");
  return `${download ? "attachment" : "inline"}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * The edge cache, where it exists. On *.workers.dev the Cache API silently does nothing, so there it would only
 * cost a lookup and a second copy of every body streamed through the Worker. A custom domain turns it on.
 */
function edgeCache(u: URL): Cache | undefined {
  if (u.hostname.endsWith(".workers.dev")) return undefined;
  return typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
}

async function handleGet(req: Request, env: Env, ctx: ExecutionContext, u: URL): Promise<Response> {
  const key = decodeKey(u.pathname.slice(3));
  const exp = Number(u.searchParams.get("exp") ?? "0");
  const sig = u.searchParams.get("sig") ?? "";
  const dl = u.searchParams.get("dl") === "1" ? "1" : "0";
  const fn = u.searchParams.get("fn") ?? "";
  const nowSec = Math.floor(Date.now() / 1000);
  if (!key || !Number.isInteger(exp) || exp < nowSec || !sig) {
    return new Response("Forbidden", { status: 403, headers: CORS_HEADERS });
  }
  const expected = await sign(env.EDGE_BLOB_SECRET, `GET\n${key}\n${exp}\n${dl}\n${fn}`);
  if (!safeEqual(expected, sig)) {
    return new Response("Forbidden", { status: 403, headers: CORS_HEADERS });
  }

  // Canonical edge cache key (never exposed without valid HMAC above).
  const cache = edgeCache(u);
  const cacheUrl = new URL(`https://echomail-blob-cache.internal/b/${key}`);
  if (dl === "1") cacheUrl.searchParams.set("dl", "1");
  if (fn) cacheUrl.searchParams.set("fn", fn);
  const cacheReq = new Request(cacheUrl.toString(), { method: "GET" });

  if (cache) {
    const hit = await cache.match(cacheReq);
    if (hit) {
      const h = new Headers(hit.headers);
      h.set("Cache-Control", "private, max-age=31536000, immutable");
      h.set("X-Echo-Edge", "hit");
      return new Response(hit.body, { status: 200, headers: h, encodeBody: "manual" } as ResponseInit);
    }
  }

  const obj = await env.BUCKET.get(key);
  if (!obj) return new Response("Not found", { status: 404, headers: CORS_HEADERS });

  const h = new Headers(CORS_HEADERS);
  obj.writeHttpMetadata(h);
  if (!h.has("Content-Type")) h.set("Content-Type", "application/octet-stream");
  h.set("Content-Length", String(obj.size));
  h.set("ETag", obj.etag);
  h.set("Cache-Control", "private, max-age=31536000, immutable");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Content-Security-Policy", "default-src 'none'; sandbox");
  h.set("X-Echo-Edge", "miss");
  if (fn) h.set("Content-Disposition", contentDisposition(fn, dl === "1"));

  if (cache && obj.size <= MAX_CACHEABLE_BYTES) {
    const [clientBody, cacheBody] = obj.body.tee();
    const ch = new Headers(h);
    ch.set("Cache-Control", "public, max-age=31536000, immutable");
    ctx.waitUntil(
      cache
        .put(cacheReq, new Response(cacheBody, { status: 200, headers: ch, encodeBody: "manual" } as ResponseInit))
        .catch(() => undefined),
    );
    return new Response(clientBody, { status: 200, headers: h, encodeBody: "manual" } as ResponseInit);
  }

  return new Response(obj.body, { status: 200, headers: h, encodeBody: "manual" } as ResponseInit);
}

async function handleImage(env: Env, u: URL): Promise<Response> {
  const user = u.searchParams.get("p") ?? "";
  const exp = Number(u.searchParams.get("exp") ?? "0");
  const sig = u.searchParams.get("sig") ?? "";
  const fail = (status: number) => new Response(null, { status, headers: { ...CORS_HEADERS, "Cache-Control": "no-store" } });
  if (!user || !Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000) || !sig) return fail(403);
  if (!safeEqual(await sign(env.EDGE_BLOB_SECRET, `IMG\n${user}\n${exp}`), sig)) return fail(403);

  const src = u.searchParams.get("u") ?? "";
  let got = await fetchImage(src, u.hostname);
  if (!got.ok) return fail(got.status);
  let small: Response | null = null;
  try {
    small = await shrink(env.IMAGES, got.body, got.type, Number(u.searchParams.get("w") ?? "0"));
  } catch {
    // Too odd or too big for Images, or the monthly allowance is used up. That used the body, so get it again.
    got = await fetchImage(src, u.hostname);
    if (!got.ok) return fail(got.status);
  }
  return new Response(small ? small.body : got.body, {
    headers: {
      ...CORS_HEADERS,
      "Content-Type": small?.headers.get("Content-Type") ?? got.type,
      "Cache-Control": "private, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

async function handlePut(req: Request, env: Env, u: URL): Promise<Response> {
  const key = decodeKey(u.pathname.slice(3));
  const exp = Number(u.searchParams.get("exp") ?? "0");
  const max = Number(u.searchParams.get("max") ?? "0");
  const ct = u.searchParams.get("ct") ?? "application/octet-stream";
  const sig = u.searchParams.get("sig") ?? "";
  const nowSec = Math.floor(Date.now() / 1000);
  if (!key || !key.startsWith("up/") || !Number.isInteger(exp) || exp < nowSec || !Number.isInteger(max) || max <= 0 || !sig) {
    return json({ ok: false, error: "Forbidden." }, 403);
  }
  const expected = await sign(env.EDGE_BLOB_SECRET, `PUT\n${key}\n${exp}\n${max}\n${ct}`);
  if (!safeEqual(expected, sig)) {
    return json({ ok: false, error: "Forbidden." }, 403);
  }
  const cl = Number(req.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(cl) && (cl <= 0 || cl > max)) {
    return json({ ok: false, error: "File exceeds allowed size." }, 413);
  }
  if (!req.body) return json({ ok: false, error: "Empty upload." }, 400);

  let stored: R2Object;
  const fixedStreamCtor = (globalThis as unknown as { FixedLengthStream?: new (len: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  try {
    if (Number.isInteger(cl) && cl > 0 && cl <= max && fixedStreamCtor) {
      // Cloudflare R2 requires a known-length stream; FixedLengthStream enforces exact byte count in native C++.
      const fixed = new fixedStreamCtor(cl);
      void req.body.pipeTo(fixed.writable).catch(() => undefined);
      stored = await env.BUCKET.put(key, fixed.readable, {
        httpMetadata: { contentType: ct, cacheControl: "private, max-age=31536000, immutable" },
      });
    } else {
      // Chunked upload without Content-Length (or non-workerd test env): enforce strict cap while collecting bytes.
      const reader = req.body.getReader();
      const chunks: Uint8Array[] = [];
      let seen = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        seen += value.byteLength;
        if (seen > max) {
          await reader.cancel().catch(() => undefined);
          return json({ ok: false, error: "File exceeds allowed size." }, 413);
        }
        chunks.push(value);
      }
      if (seen <= 0) return json({ ok: false, error: "Empty upload." }, 400);
      const buf = new Uint8Array(seen);
      let off = 0;
      for (const c of chunks) (buf.set(c, off), (off += c.byteLength));
      stored = await env.BUCKET.put(key, buf.buffer, {
        httpMetadata: { contentType: ct, cacheControl: "private, max-age=31536000, immutable" },
      });
    }
  } catch {
    return json({ ok: false, error: "Upload failed." }, 502);
  }
  if (stored.size <= 0 || stored.size > max) {
    await env.BUCKET.delete(key).catch(() => undefined);
    return json({ ok: false, error: "File exceeds allowed size." }, 413);
  }

  const receiptExp = Math.floor(Date.now() / 1000) + RECEIPT_TTL_SEC;
  const receiptSig = await sign(env.EDGE_BLOB_SECRET, `RECEIPT\n${key}\n${stored.size}\n${ct}\n${receiptExp}`);
  return json({ ok: true, key, size: stored.size, contentType: ct, exp: receiptExp, sig: receiptSig });
}

async function handleDelete(req: Request, env: Env): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !safeEqual(token, env.EDGE_BLOB_SECRET)) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }
  let body: { keys?: unknown };
  try {
    body = (await req.json()) as { keys?: unknown };
  } catch {
    return json({ ok: false, error: "Bad JSON" }, 400);
  }
  const keys = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 512) : [];
  for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
    await env.BUCKET.delete(keys.slice(i, i + DELETE_CHUNK));
  }
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  if (cache && keys.length <= 100) {
    await Promise.all(
      keys.map((k) => cache.delete(new Request(`https://echomail-blob-cache.internal/b/${k}`)).catch(() => false)),
    );
  }
  return json({ ok: true, deleted: keys.length });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!env.EDGE_BLOB_SECRET) return new Response("Misconfigured", { status: 500 });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    const u = new URL(req.url);
    // Lets an app open its connection before it needs anything: no signature, no storage, no body.
    if (req.method === "GET" && u.pathname === "/ping") return new Response(null, { status: 204, headers: { ...CORS_HEADERS, "Cache-Control": "no-store" } });
    if (req.method === "GET" && u.pathname.startsWith("/b/")) return handleGet(req, env, ctx, u);
    if (req.method === "GET" && u.pathname === "/i") return handleImage(env, u);
    if (req.method === "PUT" && u.pathname.startsWith("/u/")) return handlePut(req, env, u);
    if (req.method === "POST" && u.pathname === "/admin/delete") return handleDelete(req, env);
    return new Response("Not found", { status: 404, headers: CORS_HEADERS });
  },
};
