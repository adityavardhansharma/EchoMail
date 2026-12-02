import { describe, expect, it } from "vitest";
import { BlockedUrl, assertPublicUrl, readCapped, safeFetch } from "./safeFetch";

describe("safeFetch", () => {
  it("blocks private IP literals and credentials in URLs", async () => {
    await expect(assertPublicUrl("https://127.0.0.1/")).rejects.toThrow(BlockedUrl);
    await expect(assertPublicUrl("https://169.254.169.254/latest/meta-data")).rejects.toThrow(BlockedUrl);
    await expect(assertPublicUrl("https://[::1]/")).rejects.toThrow(BlockedUrl);
    await expect(assertPublicUrl("https://user:pass@example.com/")).rejects.toThrow(BlockedUrl);
    await expect(assertPublicUrl("http://example.com/")).rejects.toThrow(BlockedUrl);
  });

  it("blocks hostnames that resolve to private IPs", async () => {
    await expect(
      assertPublicUrl("https://rebind.example/", false, async () => [{ address: "10.0.0.5" }]),
    ).rejects.toThrow(BlockedUrl);
    await expect(
      assertPublicUrl("https://public.example/", false, async () => [{ address: "93.184.216.34" }]),
    ).resolves.toBeInstanceOf(URL);
  });

  it("re-checks every redirect hop and blocks redirects to private IPs", async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://192.168.1.1/admin" } });
    await expect(
      safeFetch(
        "https://public.example/unsub",
        { method: "POST", body: "a=1", allowHttp: true },
        fetchMock,
        async () => [{ address: "93.184.216.34" }],
      ),
    ).rejects.toThrow(BlockedUrl);
  });

  it("enforces max bytes on chunked responses in readCapped", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
        controller.close();
      },
    });
    const res = new Response(stream);
    await expect(readCapped(res, 10)).rejects.toThrow("Too large.");

    const okRes = new Response(new Uint8Array([1, 2, 3, 4]));
    const bytes = await readCapped(okRes, 10);
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });
});
