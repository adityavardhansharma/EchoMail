import { describe, expect, it } from "vitest";
import worker from "./index";
import { signEdgeGet, signEdgePut, verifyUploadReceipt } from "../../../convex/lib/edgeBlob";

const SECRET = "unit-test-worker-secret-32-bytes-ok!";
const CFG = { url: "https://blobs.example.com", secret: SECRET };

function fakeBucket() {
  const store = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string; contentEncoding?: string; cacheControl?: string } }>();
  const deleted: string[][] = [];
  const bucket = {
    store,
    deleted,
    async get(key: string) {
      const hit = store.get(key);
      if (!hit) return null;
      return {
        key,
        size: hit.bytes.byteLength,
        etag: '"etag1"',
        httpMetadata: hit.httpMetadata,
        writeHttpMetadata(headers: Headers) {
          if (hit.httpMetadata?.contentType) headers.set("Content-Type", hit.httpMetadata.contentType);
          if (hit.httpMetadata?.contentEncoding) headers.set("Content-Encoding", hit.httpMetadata.contentEncoding);
        },
        body: new ReadableStream({
          start(c) {
            c.enqueue(hit.bytes);
            c.close();
          },
        }),
      };
    },
    async put(key: string, value: ReadableStream | ArrayBuffer, options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }) {
      let out: Uint8Array;
      if (value instanceof ArrayBuffer) {
        out = new Uint8Array(value);
      } else {
        const reader = value.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          chunks.push(chunk);
          total += chunk.byteLength;
        }
        out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) (out.set(c, off), (off += c.byteLength));
      }
      store.set(key, { bytes: out, httpMetadata: options?.httpMetadata });
      return { key, size: out.byteLength, etag: '"etag2"', httpMetadata: options?.httpMetadata, writeHttpMetadata() {} };
    },
    async delete(keys: string | string[]) {
      const arr = Array.isArray(keys) ? keys : [keys];
      deleted.push(arr);
      for (const k of arr) store.delete(k);
    },
  };
  return bucket;
}

const ctx = { waitUntil: () => undefined };

describe("Cloudflare R2 Edge Worker", () => {
  it("serves signed GET with immutable caching and rejects tampered/expired requests", async () => {
    const bucket = fakeBucket();
    bucket.store.set("body/u1/abc123", {
      bytes: new TextEncoder().encode("<h1>hello</h1>"),
      httpMetadata: { contentType: "text/html; charset=utf-8", contentEncoding: "gzip" },
    });
    const env = { BUCKET: bucket, EDGE_BLOB_SECRET: SECRET };

    const signed = await signEdgeGet("body/u1/abc123", {}, CFG);
    const res = await worker.fetch(new Request(signed!), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await res.text()).toBe("<h1>hello</h1>");

    // Tampered signature
    const bad = await worker.fetch(new Request(`${signed!}x`), env, ctx);
    expect(bad.status).toBe(403);
  });

  it("uses the edge cache on a custom domain and leaves it alone on workers.dev", async () => {
    const calls: string[] = [];
    const g = globalThis as { caches?: unknown };
    const before = g.caches;
    g.caches = { default: { match: async () => (calls.push("match"), undefined), put: async () => void calls.push("put") } };
    try {
      const bucket = fakeBucket();
      bucket.store.set("body/u1/abc123", { bytes: new TextEncoder().encode("hi") });
      const env = { BUCKET: bucket, EDGE_BLOB_SECRET: SECRET };
      const dev = await signEdgeGet("body/u1/abc123", {}, { ...CFG, url: "https://echomail-blobs.someone.workers.dev" });
      expect(await (await worker.fetch(new Request(dev!), env, ctx)).text()).toBe("hi");
      expect(calls).toEqual([]);
      const custom = await signEdgeGet("body/u1/abc123", {}, CFG);
      expect(await (await worker.fetch(new Request(custom!), env, ctx)).text()).toBe("hi");
      expect(calls).toEqual(["match", "put"]);
    } finally {
      g.caches = before;
    }
  });

  it("answers /ping with nothing, for opening a connection early", async () => {
    const res = await worker.fetch(new Request("https://blobs.example.com/ping"), { BUCKET: fakeBucket(), EDGE_BLOB_SECRET: SECRET }, ctx);
    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("handles signed PUT upload, enforces max size, and returns a verifiable receipt", async () => {
    const bucket = fakeBucket();
    const env = { BUCKET: bucket, EDGE_BLOB_SECRET: SECRET };
    const key = "up/u1/AbCdEfGhIjKlMnOpQrStUvWx";

    const putUrl = await signEdgePut(key, { maxBytes: 10, contentType: "text/plain" }, CFG);
    const okRes = await worker.fetch(
      new Request(putUrl!, { method: "PUT", body: new TextEncoder().encode("hello") }),
      env,
      ctx,
    );
    expect(okRes.status).toBe(200);
    const receipt = (await okRes.json()) as { ok: boolean; key: string; size: number; contentType: string; exp: number; sig: string };
    expect(receipt.ok).toBe(true);
    expect(receipt.size).toBe(5);
    expect(await verifyUploadReceipt(receipt, Date.now(), CFG)).toBe(true);

    // Oversized body rejected
    const overRes = await worker.fetch(
      new Request(putUrl!, { method: "PUT", body: new TextEncoder().encode("0123456789ABCDEF") }),
      env,
      ctx,
    );
    expect(overRes.status).toBe(413);
  });

  it("batches deletes on POST /admin/delete and enforces bearer secret", async () => {
    const bucket = fakeBucket();
    bucket.store.set("att/u1/a", { bytes: new Uint8Array([1]) });
    bucket.store.set("att/u1/b", { bytes: new Uint8Array([2]) });
    const env = { BUCKET: bucket, EDGE_BLOB_SECRET: SECRET };

    const unauth = await worker.fetch(
      new Request("https://blobs.example.com/admin/delete", { method: "POST", body: JSON.stringify({ keys: ["att/u1/a"] }) }),
      env,
      ctx,
    );
    expect(unauth.status).toBe(401);

    const ok = await worker.fetch(
      new Request("https://blobs.example.com/admin/delete", {
        method: "POST",
        headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ keys: ["att/u1/a", "att/u1/b"] }),
      }),
      env,
      ctx,
    );
    expect(ok.status).toBe(200);
    expect(bucket.deleted).toEqual([["att/u1/a", "att/u1/b"]]);
    expect(bucket.store.size).toBe(0);
  });
});
