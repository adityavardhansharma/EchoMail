"use node";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { blockedHostname, isPrivateAddress } from "./netGuard";

export class BlockedUrl extends Error {}

export type LookupFn = (host: string) => Promise<Array<{ address: string }>>;

const defaultLookup: LookupFn = (host) => lookup(host, { all: true, verbatim: true });

/** Resolves the host and refuses private / loopback / link-local targets. */
export async function assertPublicUrl(
  raw: string,
  allowHttp = false,
  lookupImpl: LookupFn = defaultLookup,
): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) {
    throw new BlockedUrl("Only https links are allowed.");
  }
  if (u.username || u.password) {
    throw new BlockedUrl("Links with credentials are not allowed.");
  }
  if (blockedHostname(u.hostname)) {
    throw new BlockedUrl("That host is not allowed.");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookupImpl(host);
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new BlockedUrl("That host is not allowed.");
  }
  return u;
}

/** fetch with manual redirects (each hop re-checked), a timeout, and no credentials. */
export async function safeFetch(
  raw: string,
  init: RequestInit & { maxRedirects?: number; timeoutMs?: number; allowHttp?: boolean } = {},
  fetchImpl: typeof fetch = fetch,
  lookupImpl: LookupFn = defaultLookup,
): Promise<Response> {
  const { maxRedirects = 3, timeoutMs = 10_000, allowHttp = false, ...rest } = init;
  const reqInit: RequestInit = { ...rest };
  let url = raw;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(url, allowHttp, lookupImpl);
    const res = await fetchImpl(url, {
      ...reqInit,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status < 300 || res.status >= 400 || res.status === 304) return res;
    const loc = res.headers.get("location");
    if (!loc || hop >= maxRedirects) throw new BlockedUrl("Too many redirects.");
    url = new URL(loc, url).toString();
    // RFC 8058: a POST stays a POST only on 307/308; 301/302/303 become a GET without a body.
    if (![307, 308].includes(res.status)) {
      reqInit.method = "GET";
      delete reqInit.body;
    }
  }
}

/** Reads a response body up to `max` bytes without trusting Content-Length. */
export async function readCapped(res: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) throw new Error("Too large.");
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error("Too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}
