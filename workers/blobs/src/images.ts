// GET /i?p=<user>&exp=&sig=&u=<image url>  A remote image from a message, fetched by the Worker instead of the phone.
//
// The sender's server sees Cloudflare, not the reader's address or device, and the phone uses the connection it
// already has instead of opening one to every host a newsletter names. The pass (convex/lib/edgeBlob.ts) keeps
// strangers out; the checks here keep people with a pass to images on the public internet.
import { isPrivateAddress } from "../../../convex/lib/netGuard";

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10_000;

/** The address to fetch, or null when it isn't a plain public web address. */
export function publicUrl(raw: string, ownHost: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.port || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host === ownHost.toLowerCase()) return null; // never itself: that would loop
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return isPrivateAddress(host.replace(/^\[|\]$/g, "")) ? null : u;
  if (!host.includes(".") || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return null;
  return u;
}

/** Stops a body that turns out longer than it said, or never said. */
function capped(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        seen += chunk.byteLength;
        if (seen > max) c.error(new Error("too large"));
        else c.enqueue(chunk);
      },
    }),
  );
}

/** The Cloudflare Images binding (optional, see wrangler.toml). */
export interface ImagesBinding {
  input(stream: ReadableStream<Uint8Array>): {
    transform(t: { width: number; fit: "scale-down" }): { output(o: { format: "image/webp"; quality: number }): Promise<{ response(): Response }> };
  };
}

/** Few widths, so phones of different sizes share results (Images bills each distinct one). */
const WIDTHS = [720, 1080, 1440];
export const widthFor = (asked: number): number => WIDTHS.find((w) => w >= asked) ?? WIDTHS[WIDTHS.length - 1];

/** Formats worth making smaller. GIFs may move and SVGs have no size, so both pass through. */
const SHRINKABLE = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

/** The image as WebP no wider than the screen, or null to send it as it came. */
export async function shrink(images: ImagesBinding | undefined, body: ReadableStream<Uint8Array>, type: string, asked: number): Promise<Response | null> {
  if (!images || !SHRINKABLE.has(type) || !(asked > 0)) return null;
  const out = await images.input(body).transform({ width: widthFor(asked), fit: "scale-down" }).output({ format: "image/webp", quality: 80 });
  return out.response();
}

export type Fetched = { ok: true; body: ReadableStream<Uint8Array>; type: string } | { ok: false; status: number };

/** Fetches an image, checking every address on the way: a public host can redirect to a private one. */
export async function fetchImage(raw: string, ownHost: string, fetcher: typeof fetch = fetch): Promise<Fetched> {
  let url = publicUrl(raw, ownHost);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!url) return { ok: false, status: 400 };
    let res: Response;
    try {
      res = await fetcher(url.toString(), {
        redirect: "manual",
        headers: { Accept: "image/avif,image/webp,image/*;q=0.8", "User-Agent": "Mozilla/5.0 (compatible; MailImageProxy)" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // Newsletter images are the same for everyone who got them; Cloudflare may keep them near the reader.
        cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 86400, "300-599": 0 } },
      } as RequestInit);
    } catch {
      return { ok: false, status: 502 };
    }
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!to) return { ok: false, status: 502 };
      let next: string;
      try {
        next = new URL(to, url).toString();
      } catch {
        return { ok: false, status: 400 };
      }
      url = publicUrl(next, ownHost);
      continue;
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const length = Number(res.headers.get("content-length") ?? "0");
    if (!res.ok || !res.body || !type.startsWith("image/") || length > MAX_IMAGE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, status: !res.ok ? 404 : length > MAX_IMAGE_BYTES ? 413 : 415 };
    }
    return { ok: true, body: capped(res.body as ReadableStream<Uint8Array>, MAX_IMAGE_BYTES), type };
  }
  return { ok: false, status: 508 };
}
