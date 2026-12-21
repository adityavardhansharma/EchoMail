import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { fetchImage, MAX_IMAGE_BYTES, publicUrl } from "./images";
import { signImagePass } from "../../../convex/lib/edgeBlob";

const SECRET = "unit-test-worker-secret-32-bytes-ok!";
const CFG = { url: "https://blobs.example.com", secret: SECRET };
const env = { BUCKET: {} as never, EDGE_BLOB_SECRET: SECRET };
const ctx = { waitUntil: () => undefined };
const png = (init: ResponseInit = {}) => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" }, ...init });
const to = (location: string) => new Response(null, { status: 302, headers: { Location: location } });

afterEach(() => vi.unstubAllGlobals());

describe("image proxy", () => {
  it("only accepts plain public web addresses", () => {
    for (const ok of ["https://cdn.example.com/a.png?x=1", "http://images.example.org/b.gif", "https://93.184.216.34/a.png"]) expect(publicUrl(ok, "blobs.example.com")).not.toBeNull();
    for (const bad of [
      "ftp://example.com/a.png", "file:///etc/passwd", "https://localhost/a", "https://router.local/a", "https://metadata.google.internal/x",
      "http://127.0.0.1/a", "http://169.254.169.254/latest", "http://10.0.0.1/", "http://[::1]/", "http://2130706433/", "http://0x7f.1/",
      "https://user:pw@example.com/a", "https://example.com:8443/a", "https://BLOBS.example.com/i?u=x", "https://blobs.example.com./i", "nonsense",
    ]) expect(publicUrl(bad, "blobs.example.com"), bad).toBeNull();
  });

  it("follows redirects, but not to private addresses or forever", async () => {
    const good = vi.fn().mockResolvedValueOnce(to("/b.png")).mockResolvedValueOnce(png());
    expect(await fetchImage("https://a.example.com/a.png", "x.com", good)).toMatchObject({ ok: true, type: "image/png" });
    expect(good.mock.calls[1][0]).toBe("https://a.example.com/b.png");
    const inward = vi.fn().mockResolvedValueOnce(to("http://169.254.169.254/"));
    expect(await fetchImage("https://a.example.com/a.png", "x.com", inward)).toEqual({ ok: false, status: 400 });
    expect(inward).toHaveBeenCalledTimes(1);
    const loop = vi.fn().mockImplementation(async () => to("/again"));
    expect(await fetchImage("https://a.example.com/a.png", "x.com", loop)).toEqual({ ok: false, status: 508 });
  });

  it("refuses what isn't an image, or is too big", async () => {
    const page = vi.fn().mockResolvedValue(new Response("<html>", { headers: { "Content-Type": "text/html" } }));
    expect(await fetchImage("https://a.example.com/", "x.com", page)).toEqual({ ok: false, status: 415 });
    const big = vi.fn().mockResolvedValue(png({ headers: { "Content-Type": "image/png", "Content-Length": String(MAX_IMAGE_BYTES + 1) } }));
    expect(await fetchImage("https://a.example.com/", "x.com", big)).toEqual({ ok: false, status: 413 });
  });

  it("shrinks photos when Images is bound, and sends the original when that fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => png()));
    const pass = await signImagePass("u1", Date.now(), CFG);
    const widths: number[] = [];
    const images = (broken: boolean) => ({
      input: () => ({
        transform: ({ width }: { width: number }) => ({
          output: async () => {
            widths.push(width);
            if (broken) throw new Error("9422");
            return { response: () => new Response(new Uint8Array([9]), { headers: { "Content-Type": "image/webp" } }) };
          },
        }),
      }),
    });
    const at = (e: object) => worker.fetch(new Request(`https://blobs.example.com/i?${pass}&w=1000&u=${encodeURIComponent("https://cdn.example.com/a.png")}`), { ...env, ...e }, ctx);
    const small = await at({ IMAGES: images(false) });
    expect(small.headers.get("Content-Type")).toBe("image/webp");
    expect(new Uint8Array(await small.arrayBuffer())).toEqual(new Uint8Array([9]));
    const original = await at({ IMAGES: images(true) });
    expect(original.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(widths).toEqual([1080, 1080]);
  });

  it("needs a valid pass, and sends nothing about the reader", async () => {
    const upstream = vi.fn().mockResolvedValue(png());
    vi.stubGlobal("fetch", upstream);
    const pass = await signImagePass("u1", Date.now(), CFG);
    const at = (p: string) => worker.fetch(new Request(`https://blobs.example.com/i?${p}&u=${encodeURIComponent("https://cdn.example.com/a.png")}`, { headers: { Cookie: "a=b", "X-Forwarded-For": "1.2.3.4" } }), env, ctx);
    expect((await at(pass!.replace("p=u1", "p=u2"))).status).toBe(403);
    expect((await at("p=u1&exp=1&sig=x")).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    const res = await at(pass!);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(Object.keys(upstream.mock.calls[0][1].headers)).toEqual(["Accept", "User-Agent"]);
  });
});
