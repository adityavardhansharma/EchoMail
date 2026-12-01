// Remote images in mail load only when the person asks, and then through this proxy:
// no cookies, no referrer, a generic user agent, images only.
import { protocol, session } from "electron";

export const IMAGE_SCHEME = "echoimg";
const MAX_BYTES = 15 * 1024 * 1024;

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

export function handleImageScheme(): void {
  const ses = session.fromPartition("echomail-image-proxy");
  protocol.handle(IMAGE_SCHEME, async (req) => {
    const remote = remoteFrom(req.url);
    if (!remote) return new Response(null, { status: 404 });
    try {
      const res = await ses.fetch(remote, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { "User-Agent": "Mozilla/5.0 (EchoMail image proxy)", Accept: "image/*" },
      } as RequestInit);
      const type = res.headers.get("content-type") ?? "";
      const len = Number(res.headers.get("content-length") ?? 0);
      if (!res.ok || !type.startsWith("image/") || len > MAX_BYTES) return new Response(null, { status: 404 });
      return new Response(await res.arrayBuffer(), { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600" } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
