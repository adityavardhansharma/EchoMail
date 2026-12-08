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

const BLOCK_TAGS = new Set(["P", "DIV", "TR", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "HR"]);
const HEADING_TAGS = new Set(["H1", "H2", "H3"]);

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
const PREPARED_BYTES = 10 * 1024 * 1024;
let preparedBytes = 0;

/** Flush prepared HTML cache (called on tray sleep or sign-out). */
export function clearPreparedCache(): void {
  prepared.clear();
  preparedBytes = 0;
}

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

  const counts = { held: 0, trackers: 0 };
  let mismatchedLinks = 0;
  let designed = false;
  let ownDark = false;
  let blocks = 0;
  let shown = 0;
  let held = 0;
  let breaks = 0;
  let headings = 0;

  // Single-pass DOM walk: replaces ~15 separate querySelectorAll traversals across design detection, image/tracker
  // rewriting, CSS URL rewriting, link checking, and height-hint counting.
  const toRemove: Element[] = [];
  const stack: Element[] = [body];
  while (stack.length) {
    const el = stack.pop()!;
    const children = el.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);

    const tag = el.tagName;
    if (BLOCK_TAGS.has(tag)) blocks++;
    if (HEADING_TAGS.has(tag)) headings++;
    if (tag === "BR") breaks++;

    if (!designed) {
      if (el.hasAttribute("bgcolor") || el.hasAttribute("background")) designed = true;
      else if (tag === "TABLE" && Number(el.getAttribute("width")) >= 400) designed = true;
    }

    if (tag === "STYLE") {
      const rawCss = el.textContent ?? "";
      if (!designed && PAINTS.test(rawCss)) designed = true;
      if (!ownDark && hasOwnDarkMode(rawCss)) ownDark = true;
      el.textContent = rewriteCssUrls(unescapeCss(rawCss).replace(/@import[^;]+;?/gi, ""), opts, counts);
      continue;
    }

    const styleAttr = el.getAttribute("style");
    if (styleAttr) {
      if (!designed && PAINTS.test(styleAttr)) designed = true;
      if (/url\(|image-set\(|\\/i.test(styleAttr)) {
        const s = unescapeCss(styleAttr);
        if (/url\(|image-set\(/i.test(s)) {
          el.setAttribute("style", rewriteCssUrls(s, opts, counts, { width: el.getAttribute("width"), height: el.getAttribute("height"), style: s }));
        }
      }
    }

    if (el.hasAttribute("background")) {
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

    if (tag === "IMG") {
      const src = (el.getAttribute("src") ?? "").trim();
      if (src.toLowerCase().startsWith("cid:")) {
        const u = opts.inline[src.slice(4).replace(/^<|>$/g, "")];
        if (u) {
          el.setAttribute("src", u);
          el.setAttribute("loading", "lazy");
          el.setAttribute("decoding", "async");
          shown++;
        } else {
          toRemove.push(el);
        }
        continue;
      }
      if (src.startsWith("data:image/")) {
        el.setAttribute("loading", "lazy");
        el.setAttribute("decoding", "async");
        shown++;
        continue;
      }
      if (!REMOTE.test(src)) {
        toRemove.push(el);
        continue;
      }
      if (looksLikeTracker({ src, width: el.getAttribute("width"), height: el.getAttribute("height"), style: el.getAttribute("style") })) {
        counts.trackers++;
        toRemove.push(el);
        continue;
      }
      if (opts.allowRemote) {
        el.setAttribute("src", opts.proxy ? opts.proxy + encodeURIComponent(src) : src);
        el.setAttribute("loading", "lazy");
        el.setAttribute("decoding", "async");
        shown++;
      } else {
        counts.held++;
        el.removeAttribute("src");
        el.setAttribute("data-held", "");
        held++;
      }
      continue;
    }

    if (tag === "A") {
      const href = (el.getAttribute("href") ?? "").trim();
      if (!SAFE_LINK.test(href)) {
        el.removeAttribute("href");
      } else {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
        const other = /^https?:/i.test(href) ? linkMismatch(el.textContent ?? "", href) : null;
        if (other) {
          mismatchedLinks++;
          el.setAttribute("title", `Careful: this link goes to ${other}\n${href}`);
          el.setAttribute("data-mismatch", "");
        } else {
          el.setAttribute("title", href);
        }
      }
    }
  }
  for (const el of toRemove) el.remove();

  const p = opts.palette;
  const adaptive = !!p && !designed;
  const darkened: Prepared["darkened"] = p?.dark && designed && opts.darken !== false ? (ownDark ? "own" : "auto") : null;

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
  const text = (body.textContent ?? "").replace(/\s+/g, " ").trim();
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
