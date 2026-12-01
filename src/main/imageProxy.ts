// Remote images in mail load only when the person asks, and then through this proxy:
// no cookies, no referrer, a generic user agent, raster images only.
import { protocol, session } from "electron";
import { readCapped, safeFetch, type LookupFn } from "../../convex/lib/safeFetch";

export const IMAGE_SCHEME = "echoimg";
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_CONCURRENT = 6;
const RASTER = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false } }]);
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
  return async (req: { url: string }): Promise<Response> => {
    const remote = remoteFrom(req.url);
    if (!remote) return new Response(null, { status: 404 });
    return limit(async () => {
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
        if (!res.ok || !RASTER.test(type)) return new Response(null, { status: 404 });
        const bytes = await readCapped(res, MAX_BYTES);
        return new Response(bytes, {
          headers: {
            "Content-Type": type,
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
  };
}

export function handleImageScheme(): void {
  const ses = session.fromPartition("echomail-image-proxy");
  protocol.handle(
    IMAGE_SCHEME,
    createImageProxyHandler((u, i) => ses.fetch(u as string, i as RequestInit)),
  );
}
