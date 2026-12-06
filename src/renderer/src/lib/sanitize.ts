// Mail HTML → a self-contained document for a sandboxed iframe (no scripts, no same-origin).
// Remote images are held unless asked for, and then go through the image proxy. Trackers are dropped and counted.
import createDOMPurify, { type WindowLike } from "dompurify";
import { darkenTree, hasOwnDarkMode, lightness } from "./darken";

export type Prepared = {
  doc: string;
  trackers: number;
  heldImages: number;
  mismatchedLinks: number;
  textLength: number;
  heightHint: number;
  /** True when the mail sets no backgrounds of its own, so it was drawn in the app's colors instead of on white. */
  adaptive: boolean;
  /**
   * How designed mail was put on a dark app: "own" = the mail's own prefers-color-scheme: dark styles,
   * "auto" = its colors were remapped. Null when it's drawn as sent (light app, undesigned mail, or `darken: false`).
   */
  darkened: "own" | "auto" | null;
};

/** The app's colors, used to draw mail that has no design of its own so it reads like the rest of the app. */
export type Palette = { bg: string; ink: string; soft: string; faint: string; line: string; dark: boolean };

export type PrepareOptions = {
  /** Load remote images (through `proxy`). */
  allowRemote: boolean;
  /** Prefix that turns a remote URL into a proxied one, e.g. "echoimg://proxy/?u=". Empty = load directly (browser preview only). */
  proxy: string;
  /** Inline images: content-id → short-lived signed URL. */
  inline: Record<string, string>;
  /** Draw undesigned mail (no backgrounds, no fixed-width layout) in these colors. Without it, mail is drawn on white. */
  palette?: Palette;
  /** With a dark palette, put designed mail on dark too (default). False shows it on the light page it was made for. */
  darken?: boolean;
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

const PAINTS = /(^|[;{\s])background(-color|-image)?\s*:\s*(?!\s*(transparent|none|inherit|initial)\s*(!important)?\s*(;|}|$))/i;

/**
 * Mail that paints its own backgrounds or lays itself out on a fixed-width canvas was designed for a light page
 * and keeps it. Everything else (people writing to people) is drawn in the app's colors.
 */
function isDesigned(body: HTMLElement): boolean {
  if (body.querySelector("[bgcolor],[background]")) return true;
  for (const el of Array.from(body.querySelectorAll("[style]"))) if (PAINTS.test(el.getAttribute("style") ?? "")) return true;
  for (const st of Array.from(body.querySelectorAll("style"))) if (PAINTS.test(st.textContent ?? "")) return true;
  for (const t of Array.from(body.querySelectorAll("table[width]"))) if (Number(t.getAttribute("width")) >= 400) return true;
  return false;
}

const SAFE_LINK = /^(https?:|mailto:)/i;
const REMOTE = /^https?:\/\//i;
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

const unescapeCss = (s: string) =>
  s
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, h) => {
      const cp = parseInt(h, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/\\(.)/g, "$1");

function rewriteCssUrls(
  css: string,
  opts: PrepareOptions,
  counts: { held: number; trackers: number },
  el?: { width?: string | null; height?: string | null; style?: string | null },
): string {
  const decoded = unescapeCss(css).replace(/(-webkit-)?image-set\([^)]*\)/gi, "none");
  return decoded.replace(CSS_URL, (_m, _q, url: string) => {
    if (url.startsWith("cid:")) {
      const u = opts.inline[url.slice(4)];
      return u ? `url("${u}")` : "none";
    }
    if (REMOTE.test(url)) {
      if (looksLikeTracker({ src: url, width: el?.width, height: el?.height, style: el?.style })) {
        counts.trackers++;
        return "none";
      }
      if (!opts.allowRemote) {
        counts.held++;
        return "none";
      }
      return `url("${opts.proxy ? opts.proxy + encodeURIComponent(url) : url}")`;
    }
    return url.startsWith("data:image/") ? `url("${url}")` : "none";
  });
}

/** One DOMPurify per window: building it (its element and attribute tables, a parser) is the expensive part. */
const purifiers = new WeakMap<object, ReturnType<typeof createDOMPurify>>();

/**
 * Results for recently shown (or pre-rendered) messages. Bodies never change, so going back to one, or opening one
 * that was prepared ahead of time, is a lookup. Keyed by the HTML itself (a string's hash is computed once and
 * kept, so no copy of a large body is made) and then by the options that shape the result. Bounded by bytes.
 */
const prepared = new Map<string, Map<string, Prepared>>();
const PREPARED_BYTES = 24 * 1024 * 1024;
let preparedBytes = 0;

const optionsKey = (o: PrepareOptions) => JSON.stringify([o.allowRemote, o.proxy, o.inline, o.palette ?? null, o.darken ?? true]);

/** Whether this message is already prepared with these options. */
export function isPrepared(html: string, opts: PrepareOptions): boolean {
  return !!prepared.get(html)?.has(optionsKey(opts));
}

export function prepareMessageHtml(html: string, opts: PrepareOptions): Prepared {
  if (opts.window) return prepareUncached(html, opts); // tests and print use their own document
  if (html.length * 2 > PREPARED_BYTES / 8) return prepareUncached(html, opts); // too big to keep
  const key = optionsKey(opts);
  let byOpts = prepared.get(html);
  if (byOpts) {
    prepared.delete(html);
    prepared.set(html, byOpts); // most recent last
  } else {
    prepared.set(html, (byOpts = new Map()));
    preparedBytes += html.length * 2; // the key is kept too
  }
  let out = byOpts.get(key);
  if (!out) {
    byOpts.set(key, (out = prepareUncached(html, opts)));
    preparedBytes += out.doc.length * 2;
    for (const [oldest, m] of prepared) {
      if (preparedBytes <= PREPARED_BYTES || oldest === html) break;
      for (const p of m.values()) preparedBytes -= p.doc.length * 2;
      preparedBytes -= oldest.length * 2;
      prepared.delete(oldest);
    }
  }
  return out;
}

function prepareUncached(html: string, opts: PrepareOptions): Prepared {
  const win = opts.window ?? window;
  let purify = purifiers.get(win);
  if (!purify) purifiers.set(win, (purify = createDOMPurify(win as unknown as WindowLike)));
  const body = purify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    // Keep <style> blocks from the mail's <head> (where templates put their dark-mode and responsive CSS); without this they're dropped.
    FORCE_BODY: true,
    RETURN_DOM: true,
    ADD_TAGS: ["style", "center", "font"],
    ADD_ATTR: ["target", "bgcolor", "background", "align", "valign", "color", "face", "size", "cellpadding", "cellspacing", "border", "width", "height"],
    FORBID_TAGS: ["form", "input", "button", "textarea", "select", "option", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "link", "script", "svg", "math", "video", "audio", "source", "track", "portal"],
    FORBID_ATTR: ["srcset", "action", "formaction", "ping", "poster", "xlink:href"],
    ALLOW_DATA_ATTR: false,
  }) as unknown as HTMLElement;

  const designed = isDesigned(body);
  const adaptive = !!opts.palette && !designed;
  const p = opts.palette;
  const darkened: Prepared["darkened"] = p?.dark && designed && opts.darken !== false ? (Array.from(body.querySelectorAll("style")).some((st) => hasOwnDarkMode(st.textContent ?? "")) ? "own" : "auto") : null;
  const counts = { held: 0, trackers: 0 };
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
      counts.trackers++;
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
    const s = unescapeCss(el.getAttribute("style") ?? "");
    if (/url\(|image-set\(/i.test(s)) {
      el.setAttribute("style", rewriteCssUrls(s, opts, counts, { width: el.getAttribute("width"), height: el.getAttribute("height"), style: s }));
    }
  }
  for (const el of Array.from(body.querySelectorAll("[background]"))) {
    const bg = el.getAttribute("background") ?? "";
    el.removeAttribute("background");
    if (REMOTE.test(bg)) {
      if (looksLikeTracker({ src: bg, width: el.getAttribute("width"), height: el.getAttribute("height"), style: el.getAttribute("style") })) {
        counts.trackers++;
      } else if (opts.allowRemote) {
        el.setAttribute("style", `${el.getAttribute("style") ?? ""};background-image:url("${opts.proxy ? opts.proxy + encodeURIComponent(bg) : bg}")`);
      } else {
        counts.held++;
      }
    }
  }
  for (const st of Array.from(body.querySelectorAll("style"))) {
    st.textContent = rewriteCssUrls(unescapeCss(st.textContent ?? "").replace(/@import[^;]+;?/gi, ""), opts, counts);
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
      const url = new URL(u);
      // Custom schemes (echoblob: from the local cache) have an opaque origin: allow the scheme itself.
      inlineOrigins.add(url.origin === "null" ? url.protocol : url.origin);
    } catch {
      /* skip */
    }
  }
  const imgSrc = ["data:", ...(opts.allowRemote ? [opts.proxy ? opts.proxy.split(":")[0] + ":" : "https: http:"] : []), ...inlineOrigins].join(" ");
  const csp = `default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:`;
  if (darkened === "auto" && p) darkenTree(body, { bgL: lightness(p.bg) ?? 0.08, inkL: lightness(p.ink) ?? 0.93 });
  const wrap = doc.createElement("div");
  wrap.appendChild(body);
  const text = (body.textContent ?? "").replace(/\s+/g, " ").trim();
  // The frame can't be measured from outside (no same-origin), so estimate its height from its structure.
  const blocks = body.querySelectorAll("p,div,tr,li,h1,h2,h3,h4,h5,h6,blockquote,pre,hr").length;
  const shown = body.querySelectorAll("img:not([data-held])").length;
  const held = body.querySelectorAll("img[data-held]").length;
  const breaks = body.querySelectorAll("br").length;
  const headings = body.querySelectorAll("h1,h2,h3").length;
  // Undesigned mail sits flush with the page (no margin), so its estimate can be tight; a little extra is invisible.
  const heightHint = adaptive
    ? Math.round(8 + (Math.ceil(text.length / 90) + breaks + Math.min(blocks, 400) * 0.6) * 23 + shown * 220 + held * 28)
    : Math.round(140 + Math.ceil(text.length / 80) * 22 + Math.min(blocks, 400) * 16 + headings * 30 + shown * 220 + held * 28);
  const style =
    darkened && p
      ? `html{color-scheme:${darkened === "own" ? "light dark" : "dark"};background:${p.bg}}body{margin:20px 24px;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:${p.ink};background:${p.bg};overflow-wrap:anywhere}
img{max-width:100%;height:auto}img[data-held]{display:inline-block;min-width:24px;min-height:16px;background:repeating-linear-gradient(45deg,${p.line} 0 4px,transparent 4px 8px);border-radius:4px}
a{color:${p.ink}}a[data-mismatch]{outline:1.5px dashed ${p.faint};outline-offset:2px;border-radius:2px}blockquote{margin:0 0 0 .8ex;border-left:2px solid ${p.line};padding-left:1ex;color:${p.soft}}
table{max-width:100%}pre{white-space:pre-wrap}
::-webkit-scrollbar{width:10px}::-webkit-scrollbar-thumb{background:${p.line};border-radius:8px;border:3px solid transparent;background-clip:content-box}`
      : adaptive && p
      ? `html{color-scheme:${p.dark ? "dark" : "light"};background:${p.bg}}body{margin:0;padding:1px 0;font:14px/23px system-ui,-apple-system,"Segoe UI",sans-serif;color:${p.ink};background:${p.bg};overflow-wrap:anywhere}
body *{color:inherit!important;font-family:inherit!important}
p{margin:0 0 .9em}p:last-child{margin-bottom:0}
img{max-width:100%;height:auto;border-radius:6px}img[data-held]{display:inline-block;min-width:24px;min-height:16px;background:repeating-linear-gradient(45deg,${p.line} 0 4px,transparent 4px 8px);border-radius:4px}
a{text-decoration:underline;text-decoration-color:${p.faint};text-underline-offset:2px}a:hover{text-decoration-color:${p.ink}}a[data-mismatch]{outline:1.5px dashed ${p.faint};outline-offset:2px;border-radius:2px}
blockquote{margin:.6em 0 0;border-left:2px solid ${p.line};padding-left:12px}blockquote,blockquote *,.gmail_quote,.gmail_quote *{color:${p.soft}!important}div.gmail_quote{margin-top:.8em}
hr{border:0;border-top:1px solid ${p.line}}table{max-width:100%;border-collapse:collapse}pre,code{white-space:pre-wrap;font-family:ui-monospace,Menlo,monospace!important;font-size:12.5px}
::-webkit-scrollbar{width:10px}::-webkit-scrollbar-thumb{background:${p.line};border-radius:8px;border:3px solid transparent;background-clip:content-box}`
      : `html{color-scheme:light}body{margin:20px 24px;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#111113;background:#fff;overflow-wrap:anywhere}
img{max-width:100%;height:auto}img[data-held]{display:inline-block;min-width:24px;min-height:16px;background:repeating-linear-gradient(45deg,#ececef 0 4px,#f7f7f8 4px 8px);border-radius:4px}
a{color:#111113}a[data-mismatch]{outline:1.5px dashed #6e6e76;outline-offset:2px;border-radius:2px}blockquote{margin:0 0 0 .8ex;border-left:2px solid #d3d3d8;padding-left:1ex;color:#55555c}
table{max-width:100%}pre{white-space:pre-wrap}`;
  const docHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
${style}
</style></head><body>${body.innerHTML}</body></html>`;
  return { doc: docHtml, trackers: counts.trackers, heldImages: counts.held, mismatchedLinks, textLength: text.length, heightHint, adaptive, darkened };
}
