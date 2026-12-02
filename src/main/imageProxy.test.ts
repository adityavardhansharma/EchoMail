import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  session: { fromPartition: vi.fn() },
}));

import { createImageProxyHandler, remoteFrom } from "./imageProxy";

const publicLookup = async () => [{ address: "93.184.216.34" }];

describe("imageProxy", () => {
  it("parses valid http/https remote URLs and rejects others", () => {
    expect(remoteFrom("echoimg://proxy/?u=https%3A%2F%2Fexample.com%2Fa.png")).toBe("https://example.com/a.png");
    expect(remoteFrom("echoimg://proxy/?u=file%3A%2F%2F%2Fetc%2Fpasswd")).toBeNull();
    expect(remoteFrom("echoimg://proxy/")).toBeNull();
  });

  it("blocks SVG responses", async () => {
    const handler = createImageProxyHandler(
      async () => new Response("<svg onload=alert(1)/>", { status: 200, headers: { "Content-Type": "image/svg+xml" } }),
      publicLookup,
    );
    const res = await handler({ url: "echoimg://proxy/?u=https%3A%2F%2Fexample.com%2Fx.svg" });
    expect(res.status).toBe(404);
  });

  it("blocks chunked responses exceeding 15 MB", async () => {
    const handler = createImageProxyHandler(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(1024 * 1024));
          c.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "image/png" } });
    }, publicLookup);
    const res = await handler({ url: "echoimg://proxy/?u=https%3A%2F%2Fexample.com%2Fhuge.png" });
    expect(res.status).toBe(404);
  });

  it("blocks redirects to private IPs", async () => {
    const handler = createImageProxyHandler(
      async () => new Response(null, { status: 302, headers: { location: "http://192.168.1.1/secret.png" } }),
      publicLookup,
    );
    const res = await handler({ url: "echoimg://proxy/?u=https%3A%2F%2Fexample.com%2Fredir.png" });
    expect(res.status).toBe(404);
  });

  it("serves valid raster images with nosniff and sandbox CSP", async () => {
    const handler = createImageProxyHandler(
      async () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "Content-Type": "image/png; charset=binary" } }),
      publicLookup,
    );
    const res = await handler({ url: "echoimg://proxy/?u=https%3A%2F%2Fexample.com%2Fok.png" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
  });
});
