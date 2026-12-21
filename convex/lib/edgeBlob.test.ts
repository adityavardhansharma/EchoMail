import { describe, expect, it } from "vitest";
import {
  EDGE_GET_BUCKET_SEC,
  edgeGetExpiry,
  gunzipIfNeeded,
  gzipBytes,
  signEdgeGet,
  signEdgePut,
  signImagePass,
  signUploadReceipt,
  verifyUploadReceipt,
} from "./edgeBlob";

const CFG = { url: "https://blobs.example.com", secret: "test-edge-secret-32-bytes-minimum!!" };

describe("edgeBlob signing and compression", () => {
  it("produces stable GET URLs within the same 2h expiry bucket", async () => {
    const t0 = 1_770_000_000_000;
    const u1 = await signEdgeGet("body/u1/abc", { nowMs: t0 }, CFG);
    const u2 = await signEdgeGet("body/u1/abc", { nowMs: t0 + 60_000 }, CFG);
    expect(u1).toBe(u2);
    expect(u1).toContain("https://blobs.example.com/b/body/u1/abc?");
    expect(edgeGetExpiry(t0) % EDGE_GET_BUCKET_SEC).toBe(0);
  });

  it("produces distinct signatures for download vs inline and filename changes", async () => {
    const uInline = await signEdgeGet("att/u1/xyz", { filename: "a.pdf", download: false, nowMs: 1_770_000_000_000 }, CFG);
    const uDl = await signEdgeGet("att/u1/xyz", { filename: "a.pdf", download: true, nowMs: 1_770_000_000_000 }, CFG);
    expect(uInline).not.toBe(uDl);
    expect(new URL(uDl!).searchParams.get("dl")).toBe("1");
  });

  it("gives one image pass per user and week", async () => {
    const t0 = 1_770_000_000_000;
    const a = await signImagePass("u1", t0, CFG);
    expect(await signImagePass("u1", t0 + 60_000, CFG)).toBe(a);
    expect(await signImagePass("u2", t0, CFG)).not.toBe(a);
    const exp = Number(new URLSearchParams(a!).get("exp"));
    expect(exp - t0 / 1000).toBeGreaterThan(7 * 86400);
    expect(exp - t0 / 1000).toBeLessThanOrEqual(14 * 86400);
    expect(await signImagePass("u1", t0, null)).toBeNull();
  });

  it("signs PUT URLs with max size and content type", async () => {
    const url = await signEdgePut("up/u1/AbCdEfGhIjKlMnOpQrStUvWx", { maxBytes: 1024, contentType: "application/pdf", nowMs: 1_770_000_000_000 }, CFG);
    const u = new URL(url!);
    expect(u.pathname).toBe("/u/up/u1/AbCdEfGhIjKlMnOpQrStUvWx");
    expect(u.searchParams.get("max")).toBe("1024");
    expect(u.searchParams.get("ct")).toBe("application/pdf");
    expect(u.searchParams.get("sig")).toBeTruthy();
  });

  it("verifies valid upload receipts and rejects tampered or expired ones", async () => {
    const nowMs = 1_770_000_000_000;
    const exp = Math.floor(nowMs / 1000) + 300;
    const receipt = await signUploadReceipt(
      { key: "up/u1/AbCdEfGhIjKlMnOpQrStUvWx", size: 4096, contentType: "image/png", exp },
      CFG.secret,
    );
    expect(await verifyUploadReceipt(receipt, nowMs, CFG)).toBe(true);
    expect(await verifyUploadReceipt({ ...receipt, size: 9999 }, nowMs, CFG)).toBe(false);
    expect(await verifyUploadReceipt(receipt, (exp + 10) * 1000, CFG)).toBe(false);
  });

  it("round-trips gzipped HTML bodies and passes plain bytes through untouched", async () => {
    const html = `<html><body>${"<p>Hello EchoMail newsletter content!</p>".repeat(200)}</body></html>`;
    const raw = new TextEncoder().encode(html);
    const gz = await gzipBytes(raw);
    expect(gz.length).toBeLessThan(raw.length / 4);
    expect(new TextDecoder().decode(await gunzipIfNeeded(gz))).toBe(html);
    expect(new TextDecoder().decode(await gunzipIfNeeded(raw))).toBe(html);
  });
});
