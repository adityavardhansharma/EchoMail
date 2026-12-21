// Stateless HMAC-SHA256 capability tokens for the Cloudflare Edge Worker in front of R2 (workers/blobs/).
// Pure Web Crypto only: runs identically in Convex V8 queries, mutations, actions, and tests.
//
// When EDGE_BLOB_URL and EDGE_BLOB_SECRET are set on Convex:
// - Reads: Convex queries (e.g. mail.threadMeta) mint short-lived Edge URLs directly — zero Convex action hops.
// - Uploads: client PUTs directly to the Worker; Worker streams to R2 and returns a signed receipt verified in a
//   pure Convex mutation (zero Node actions, zero R2 HEAD calls).
// - Deletes: Convex calls POST /admin/delete with up to 1,000 keys per call.
// Without those env vars (local dev, tests, or before deploying the Worker), everything falls back cleanly.
import { gunzipSync, gzipSync } from "fflate";
import { toB64Url } from "./crypto";

const enc = new TextEncoder();

/** Coarse expiry bucket (2h): URLs stay identical across query re-runs so Chromium's HTTP cache hits. */
export const EDGE_GET_BUCKET_SEC = 2 * 3600;
/** Upload tokens live 10 minutes. */
export const EDGE_PUT_TTL_SEC = 600;
/** Upload receipts returned by the Worker stay valid for 10 minutes. */
export const EDGE_RECEIPT_TTL_SEC = 600;

export type EdgeConfig = { url: string; secret: string };

export function edgeConfig(env: Record<string, string | undefined> = process.env): EdgeConfig | null {
  const url = env.EDGE_BLOB_URL?.trim().replace(/\/$/, "");
  const secret = env.EDGE_BLOB_SECRET?.trim();
  if (!url || !secret) return null;
  return { url, secret };
}

export const usingEdgeBlobs = (): boolean => edgeConfig() !== null;

const keyCache = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keyCache.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    if (keyCache.size > 8) keyCache.clear();
    keyCache.set(secret, k);
  }
  return k;
}

async function signPayload(secret: string, payload: string): Promise<string> {
  const key = await hmacKey(secret);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return toB64Url(mac);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function encodeKeyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** Deterministic coarse expiry: valid for [EDGE_GET_BUCKET_SEC, 2 * EDGE_GET_BUCKET_SEC). */
export function edgeGetExpiry(nowMs = Date.now()): number {
  const nowSec = Math.floor(nowMs / 1000);
  return (Math.floor(nowSec / EDGE_GET_BUCKET_SEC) + 2) * EDGE_GET_BUCKET_SEC;
}

/** Signs a direct GET URL to the Cloudflare R2 Worker. Safe to call inside Convex queries. */
export async function signEdgeGet(
  key: string,
  opts: { filename?: string; download?: boolean; nowMs?: number } = {},
  cfg: EdgeConfig | null = edgeConfig(),
): Promise<string | null> {
  if (!cfg) return null;
  const exp = edgeGetExpiry(opts.nowMs);
  const dl = opts.download ? "1" : "0";
  const fn = opts.filename ? opts.filename.replace(/[\r\n]/g, "_").slice(0, 255) : "";
  const sig = await signPayload(cfg.secret, `GET\n${key}\n${exp}\n${dl}\n${fn}`);
  const u = new URL(`${cfg.url}/b/${encodeKeyPath(key)}`);
  u.searchParams.set("exp", String(exp));
  if (dl === "1") u.searchParams.set("dl", "1");
  if (fn) u.searchParams.set("fn", fn);
  u.searchParams.set("sig", sig);
  return u.toString();
}

/** Signs a direct PUT URL to the Cloudflare R2 Worker with strict max-size and content-type binding. */
export async function signEdgePut(
  key: string,
  opts: { maxBytes: number; contentType: string; nowMs?: number },
  cfg: EdgeConfig | null = edgeConfig(),
): Promise<string | null> {
  if (!cfg) return null;
  const exp = Math.floor((opts.nowMs ?? Date.now()) / 1000) + EDGE_PUT_TTL_SEC;
  const max = Math.max(1, Math.floor(opts.maxBytes));
  const ct = opts.contentType || "application/octet-stream";
  const sig = await signPayload(cfg.secret, `PUT\n${key}\n${exp}\n${max}\n${ct}`);
  const u = new URL(`${cfg.url}/u/${encodeKeyPath(key)}`);
  u.searchParams.set("exp", String(exp));
  u.searchParams.set("max", String(max));
  u.searchParams.set("ct", ct);
  u.searchParams.set("sig", sig);
  return u.toString();
}

/** Image passes last one to two weeks, so an image's address (and the phone's copy of it) stays the same for days. */
export const EDGE_IMAGE_BUCKET_SEC = 7 * 86400;

/**
 * A pass for the Worker's image proxy: `<url>/i?<pass>&u=<image>`. It names the user, so only signed-in people can
 * fetch through it, and holds for any image: the addresses are inside mail the phone already has.
 */
export async function signImagePass(userId: string, nowMs = Date.now(), cfg: EdgeConfig | null = edgeConfig()): Promise<string | null> {
  if (!cfg) return null;
  const exp = (Math.floor(nowMs / 1000 / EDGE_IMAGE_BUCKET_SEC) + 2) * EDGE_IMAGE_BUCKET_SEC;
  const sig = await signPayload(cfg.secret, `IMG\n${userId}\n${exp}`);
  return new URLSearchParams({ p: userId, exp: String(exp), sig }).toString();
}

export type UploadReceipt = {
  key: string;
  size: number;
  contentType: string;
  exp: number;
  sig: string;
};

/** Signs a Worker upload receipt (also used in tests). */
export async function signUploadReceipt(
  r: Omit<UploadReceipt, "sig">,
  secret: string,
): Promise<UploadReceipt> {
  const sig = await signPayload(secret, `RECEIPT\n${r.key}\n${r.size}\n${r.contentType}\n${r.exp}`);
  return { ...r, sig };
}

/** Verifies a Worker upload receipt inside a Convex mutation (no R2 HEAD or Node action needed). */
export async function verifyUploadReceipt(
  receipt: UploadReceipt,
  nowMs = Date.now(),
  cfg: EdgeConfig | null = edgeConfig(),
): Promise<boolean> {
  if (!cfg) return false;
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isInteger(receipt.size) || receipt.size <= 0) return false;
  if (!Number.isInteger(receipt.exp) || receipt.exp < nowSec || receipt.exp > nowSec + EDGE_RECEIPT_TTL_SEC + 60) return false;
  const expected = await signPayload(cfg.secret, `RECEIPT\n${receipt.key}\n${receipt.size}\n${receipt.contentType}\n${receipt.exp}`);
  return timingSafeEqual(expected, receipt.sig);
}

/** Gzip-compresses bytes using pure-JS fflate (Convex V8 isolates do not implement Web CompressionStream). */
export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const gz = gzipSync(bytes, { level: 6 });
  return new Uint8Array(gz);
}

/** Decompresses gzip bytes if they start with the gzip magic header (0x1f 0x8b); otherwise returns as-is. */
export async function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return gunzipSync(bytes);
}
