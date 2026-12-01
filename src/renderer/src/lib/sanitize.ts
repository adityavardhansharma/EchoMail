// Mail HTML → a self-contained document for a sandboxed iframe (no scripts, no same-origin).
// Remote images are held unless asked for, and then go through the image proxy. Trackers are dropped and counted.
import createDOMPurify, { type WindowLike } from "dompurify";

export type Prepared = { doc: string; trackers: number; heldImages: number; mismatchedLinks: number; textLength: number; heightHint: number };

export type PrepareOptions = {
  /** Load remote images (through `proxy`). */
  allowRemote: boolean;
  /** Prefix that turns a remote URL into a proxied one, e.g. "echoimg://proxy/?u=". Empty = load directly (browser preview only). */
  proxy: string;
  /** Inline images: content-id → short-lived signed URL. */
  inline: Record<string, string>;
  /** For tests: a DOM window (jsdom). */
  window?: Window;
};

const TRACKER_HOSTS = [
  "list-manage.com", "mailchimp.com", "sendgrid.net", "mandrillapp.com", "hubspot", "hs-analytics", "mailtrack", "mixmax", "yesware",
  "streak.com", "superhuman", "pixel.", "open.", "tracking.", "track.", "mktoresp", "exct.net", "rs6.net", "sparkpostmail", "klclick",
  "customer.io", "intercom-mail", "convertkit", "beehiiv", "substack.com/o/", "google-analytics", "doubleclick",
];

/** A 1×1 (or invisible) image, or a known tracking host / open-pixel path. */
export function looksLikeTracker(img: { src: string; width?: string | null; height?: string | null; style?: string | null }): boolean {
  const w = Number(img.width ?? NaN);
  const h = Number(img.height ?? NaN);
  if ((w <= 2 && w >= 0) || (h <= 2 && h >= 0)) return true;
  const style = (img.style ?? "").replace(/\s+/g, "").toLowerCase();
  if (/display:none|visibility:hidden|(^|;)(width|height):[0-2]px/.test(style)) return true;
  const src = img.src.toLowerCase();
  if (TRACKER_HOSTS.some((t) => src.includes(t))) return true;
  return /\/(open|track|pixel|beacon|wf\/open|e\/o)(\.gif|\.png|\/|\?|$)/.test(src);
}

const HOSTLIKE = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i;

/** The link says one site but goes to another (phishing tell). */
export function linkMismatch(text: string, href: string): string | null {
  const shown = text.trim().match(HOSTLIKE)?.[1]?.toLowerCase().replace(/^www\./, "");
  if (!shown) return null;
  let host: string;
  try {
    host = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (!host || host === shown || host.endsWith(`.${shown}`) || shown.endsWith(`.${host}`)) return null;
  return host;
}

const SAFE_LINK = /^(https?:|mailto:)/i;
const REMOTE = /^https?:\/\//i;
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

function rewriteCssUrls(css: string, opts: PrepareOptions, counts: { held: number }): string {
  return css.replace(CSS_URL, (_m, _q, url: string) => {
    if (url.startsWith("cid:")) {
      const u = opts.inline[url.slice(4)];
      return u ? `url("${u}")` : "none";
    }
    if (REMOTE.test(url)) {
      if (!opts.allowRemote) {
        counts.held++;
        return "none";
      }
      return `url("${opts.proxy ? opts.proxy + encodeURIComponent(url) : url}")`;
    }
    return url.startsWith("data:image/") ? `url("${url}")` : "none";
  });
}

export function prepareMessageHtml(html: string, opts: PrepareOptions): Prepared {
  const win = opts.window ?? window;
  const purify = createDOMPurify(win as unknown as WindowLike);
  const body = purify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    RETURN_DOM: true,
    ADD_TAGS: ["style", "center", "font"],
    ADD_ATTR: ["target", "bgcolor", "background", "align", "valign", "color", "face", "size", "cellpadding", "cellspacing", "border", "width", "height"],
    FORBID_TAGS: ["form", "input", "button", "textarea", "select", "option", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "link", "script", "svg", "math", "video", "audio", "source", "track", "portal"],
    FORBID_ATTR: ["srcset", "action", "formaction", "ping", "poster", "xlink:href"],
    ALLOW_DATA_ATTR: false,
  }) as unknown as HTMLElement;

  let trackers = 0;
  const counts = { held: 0 };
  let mismatchedLinks = 0;
  const doc = body.ownerDocument;

  for (const img of Array.from(body.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") ?? "").trim();
    if (src.toLowerCase().startsWith("cid:")) {
      const u = opts.inline[src.slice(4).replace(/^<|>$/g, "")];
      if (u) img.setAttribute("src", u);
      else img.remove();
      continue;
    }
    if (src.startsWith("data:image/")) continue;
    if (!REMOTE.test(src)) {
      img.remove();
      continue;
    }
    if (looksLikeTracker({ src, width: img.getAttribute("width"), height: img.getAttribute("height"), style: img.getAttribute("style") })) {
      trackers++;
      img.remove();
      continue;
    }
    if (opts.allowRemote) {
      img.setAttribute("src", opts.proxy ? opts.proxy + encodeURIComponent(src) : src);
    } else {
      counts.held++;
      img.removeAttribute("src");
      img.setAttribute("data-held", "");
    }
  }

  for (const el of Array.from(body.querySelectorAll("[style]"))) {
    const s = el.getAttribute("style") ?? "";
    if (/url\(/i.test(s)) el.setAttribute("style", rewriteCssUrls(s, opts, counts));
  }
  for (const el of Array.from(body.querySelectorAll("[background]"))) {
    const bg = el.getAttribute("background") ?? "";
    el.removeAttribute("background");
    if (REMOTE.test(bg)) {
      if (opts.allowRemote) el.setAttribute("style", `${el.getAttribute("style") ?? ""};background-image:url("${opts.proxy ? opts.proxy + encodeURIComponent(bg) : bg}")`);
      else counts.held++;
    }
  }
  for (const st of Array.from(body.querySelectorAll("style"))) {
    st.textContent = rewriteCssUrls((st.textContent ?? "").replace(/@import[^;]+;?/gi, ""), opts, counts);
  }

  for (const a of Array.from(body.querySelectorAll("a"))) {
    const href = (a.getAttribute("href") ?? "").trim();
    if (!SAFE_LINK.test(href)) {
      a.removeAttribute("href");
      continue;
    }
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
    const other = /^https?:/i.test(href) ? linkMismatch(a.textContent ?? "", href) : null;
    if (other) {
      mismatchedLinks++;
      a.setAttribute("title", `Careful: this link goes to ${other}\n${href}`);
      a.setAttribute("data-mismatch", "");
    } else a.setAttribute("title", href);
  }

  const inlineOrigins = new Set<string>();
  for (const u of Object.values(opts.inline)) {
    try {
      inlineOrigins.add(new URL(u).origin);
    } catch {
      /* skip */
    }
  }
  const imgSrc = ["data:", ...(opts.allowRemote ? [opts.proxy ? opts.proxy.split(":")[0] + ":" : "https: http:"] : []), ...inlineOrigins].join(" ");
  const csp = `default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:`;
  const wrap = doc.createElement("div");
  wrap.appendChild(body);
  const text = (body.textContent ?? "").replace(/\s+/g, " ").trim();
  // The frame can't be measured from outside (no same-origin), so estimate its height from its structure.
  const blocks = body.querySelectorAll("p,div,tr,li,h1,h2,h3,h4,h5,h6,blockquote,pre,hr").length;
  const shown = body.querySelectorAll("img:not([data-held])").length;
  const held = body.querySelectorAll("img[data-held]").length;
  const heightHint = Math.round(48 + Math.ceil(text.length / 80) * 22 + Math.min(blocks, 400) * 14 + shown * 220 + held * 28);
  const docHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
html{color-scheme:light}body{margin:16px;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111113;background:#fff;overflow-wrap:anywhere}
img{max-width:100%;height:auto}img[data-held]{display:inline-block;min-width:24px;min-height:16px;background:repeating-linear-gradient(45deg,#ececef 0 4px,#f7f7f8 4px 8px);border-radius:4px}
a{color:#111113}a[data-mismatch]{outline:1.5px dashed #6e6e76;outline-offset:2px;border-radius:2px}blockquote{margin:0 0 0 .8ex;border-left:2px solid #d3d3d8;padding-left:1ex;color:#55555c}
table{max-width:100%}pre{white-space:pre-wrap}
</style></head><body>${body.innerHTML}</body></html>`;
  return { doc: docHtml, trackers, heldImages: counts.held, mismatchedLinks, textLength: text.length, heightHint };
}
