import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { isPrepared, prepareMessageHtml, type Palette } from "../lib/sanitize";
import { useMail } from "../lib/mail";
import { blobUrl, useBody, useHelper } from "../lib/threadData";

type Att = { id: Id<"attachments">; inline: boolean; contentId: string | null; status: string; url?: string | null };

/**
 * Where this message's inline images come from:
 * 1. Direct Cloudflare Edge URL (`a.url`) minted inside threadMeta: 0 Convex actions, 0 Go helper spawn.
 * 2. Local helper cache (`echoblob:`) when Edge URLs aren't configured.
 * 3. Signed links fallback (non-blocking: HTML renders immediately and updates once links arrive).
 */
function useInlineUrls(atts: Att[], needed: boolean) {
  const { token } = useMail();
  const inlineAtts = useMemo(() => atts.filter((a) => a.inline && a.contentId && a.status === "stored"), [atts]);
  const direct = useMemo(() => {
    if (!inlineAtts.length) return {};
    const allHaveEdge = inlineAtts.every((a) => !!a.url);
    if (!allHaveEdge) return null;
    const byCid: Record<string, string> = {};
    for (const a of inlineAtts) byCid[a.contentId!] = a.url!;
    return byCid;
  }, [inlineAtts]);
  const needFallback = needed && inlineAtts.length > 0 && direct === null;
  const helper = useHelper(needFallback);
  const sign = useAction(api.files.signedUrls);
  const ids = useMemo(() => inlineAtts.map((a) => a.id), [inlineAtts]);
  const cached = useMemo(() => {
    if (direct !== null) return direct;
    if (!helper) return null;
    const byCid: Record<string, string> = {};
    for (const a of inlineAtts) byCid[a.contentId!] = blobUrl("att", a.id);
    return byCid;
  }, [direct, helper, inlineAtts]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = ids.join(",");
  useEffect(() => {
    if (direct !== null || helper !== false || !needed || !ids.length) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await sign({ sessionToken: token, attachmentIds: ids });
        if (!alive) return;
        if (r.ok) {
          const byCid: Record<string, string> = {};
          for (const a of inlineAtts) if (a.contentId && r.urls[a.id]) byCid[a.contentId] = r.urls[a.id];
          setUrls((old) => (JSON.stringify(Object.keys(old).sort()) === JSON.stringify(Object.keys(byCid).sort()) && Object.keys(old).length ? old : byCid));
          timer = setTimeout(load, Math.max(30_000, r.expiresAt - Date.now() - 20_000));
        }
      } catch {
        /* offline or failed: show the mail without these images */
      }
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needed, token, helper, direct]);
  // Never block HTML rendering while inline image links resolve.
  return { urls: cached ?? urls };
}

/** The app's live colors (they follow the system theme), so undesigned mail reads like the rest of the app. */
/** The app's colors, as mail without its own design is drawn in. */
function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
  return { bg: v("--sheet", "#131315"), ink: v("--ink", "#ededef"), soft: v("--ink-soft", "#a0a0a8"), faint: v("--ink-faint", "#7d7d86"), line: v("--edge", "#33333a"), dark: css.colorScheme !== "light" };
}

/**
 * Prepares a message the reader is likely to open next (the threads around the cursor), when the window is idle,
 * with the options MessageBody will use, so opening it finds the sanitized, dark-mapped document ready. Only for
 * messages without inline images: their signed image links aren't known until the message is shown.
 */
export function prerenderMessage(html: string, imagesAllowed: boolean): () => void {
  const opts = { allowRemote: imagesAllowed, proxy: window.echo.imageProxy, inline: {}, palette: readPalette(), darken: true };
  if (isPrepared(html, opts)) return () => {};
  const idle = requestIdleCallback(() => void prepareMessageHtml(html, opts), { timeout: 2000 });
  return () => cancelIdleCallback(idle); // the cursor moved on before the window was idle
}

function usePalette(): Palette {
  const read = readPalette;
  const [palette, setPalette] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setPalette(read());
    mq.addEventListener("change", update);
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      mq.removeEventListener("change", update);
      obs.disconnect();
    };
  }, []);
  return palette;
}

/** Quoted lines in plain-text mail are dimmed. */
function PlainText({ text }: { text: string }) {
  return (
    <div className="mb text" data-selectable>
      {text.split("\n").map((l, i) => (
        <span key={i} className={l.startsWith(">") ? "q" : undefined}>
          {l}
          {"\n"}
        </span>
      ))}
    </div>
  );
}

export type BodyStats = { trackers: number; heldImages: number; mismatchedLinks: number; darkened: "own" | "auto" | null };

/**
 * The frame's real content height. The frame is same-origin but runs no scripts (sandbox has no allow-scripts),
 * so the app can read its layout; it re-measures as images load or the pane is resized.
 */
/**
 * Measured heights, by message and the length of its prepared document (which changes with images allowed, dark
 * mode...): going back to a message draws it at its size at once. Small keys, so the cache holds no documents.
 */
const frameHeights = new Map<string, number>();
const FRAME_HEIGHTS_MAX = 500;

/**
 * The frame's content height. Until it's known the frame is drawn at an estimate and kept invisible, so the message
 * appears once, at its real size, instead of popping in at a guess and snapping. It's measured as soon as the
 * message's document is parsed (not when every image has loaded), then again as images and layout settle.
 */
function useFrameHeight(doc: string | null, id: string) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [measured, setMeasured] = useState<{ doc: string; h: number } | null>(null);
  const cacheKey = doc ? `${id}:${doc.length}` : "";
  const known = doc ? (measured?.doc === doc ? measured.h : (frameHeights.get(cacheKey) ?? null)) : null;
  // -1: shown without a measurement (at the estimate).
  const height = known === -1 ? null : known;
  const shown = known !== null;
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame || !doc) return;
    let obs: ResizeObserver | undefined;
    let frameReq = 0;
    let poll = 0;
    let attached = false;
    // The frame starts on a blank placeholder (or, reused, on the previous message's document): only a document
    // that wasn't there when this effect started counts.
    const before = frame.contentDocument;
    const own = () => {
      const d = frame.contentDocument;
      return d && d !== before && d.documentElement && frame.contentWindow?.location.href === "about:srcdoc" && d.readyState !== "loading" ? d : null;
    };
    const read = () => {
      const d = own();
      if (!d) return;
      // Measure the content, not the frame: shrink-wrap the root so a tall frame doesn't report its own height.
      const h = Math.max(1, Math.ceil(Math.max(d.body?.scrollHeight ?? 0, d.documentElement.getBoundingClientRect().height)));
      frameHeights.delete(cacheKey);
      frameHeights.set(cacheKey, h);
      if (frameHeights.size > FRAME_HEIGHTS_MAX) frameHeights.delete(frameHeights.keys().next().value!);
      setMeasured((cur) => (cur?.doc === doc && cur.h === h ? cur : { doc, h }));
    };
    // Later changes (images arriving, reflow) are folded into one read per animation frame.
    const measure = () => {
      if (frameReq) return;
      frameReq = requestAnimationFrame(() => {
        frameReq = 0;
        read();
      });
    };
    const attach = () => {
      const d = own();
      if (!d || attached) return false;
      attached = true;
      read();
      obs = new ResizeObserver(measure);
      obs.observe(d.documentElement);
      if (d.body) obs.observe(d.body);
      for (const img of Array.from(d.images)) if (!img.complete) img.addEventListener("load", measure, { once: true });
      return true;
    };
    const watch = () => {
      poll = 0;
      if (!attached && !attach()) poll = requestAnimationFrame(watch);
    };
    const onLoad = () => (attach(), measure());
    frame.addEventListener("load", onLoad);
    watch();
    // Never left invisible: if the document can't be measured, it's shown at the estimate.
    const reveal = setTimeout(() => setMeasured((cur) => (cur?.doc === doc || frameHeights.has(cacheKey) ? cur : { doc, h: -1 })), 500);
    return () => {
      clearTimeout(reveal);
      frame.removeEventListener("load", onLoad);
      obs?.disconnect();
      if (frameReq) cancelAnimationFrame(frameReq);
      if (poll) cancelAnimationFrame(poll);
    };
  }, [doc]);
  return { ref, height, shown };
}

/**
 * Renders a message: HTML in a sandboxed iframe (no scripts, no same-origin, its own CSP),
 * plain text natively. Reports trackers / held images upward for the strip above the body.
 */
export function MessageBody({
  messageId,
  html,
  text,
  bodyInStorage,
  bodyUrl,
  bodyIncluded,
  attachments,
  allowRemote,
  showOriginal = false,
  onStats,
}: {
  messageId: Id<"messages">;
  html: string | null;
  text: string | null;
  bodyInStorage: boolean;
  /** Optional direct Cloudflare Edge URL minted inside threadMeta. */
  bodyUrl?: string | null;
  /** False when the thread came without bodies (mail.threadMeta): the body is fetched (and cached) here. */
  bodyIncluded?: boolean;
  attachments: Att[];
  allowRemote: boolean;
  /** Draw designed mail on its light page even when the app is dark. */
  showOriginal?: boolean;
  onStats: (s: BodyStats) => void;
}) {
  const body = useBody({ messageId, html, text, bodyInStorage, bodyUrl, bodyIncluded });
  const source = body.html;
  const { urls } = useInlineUrls(attachments, !!source);
  const palette = usePalette();
  const prepared = useMemo(
    () => (source ? prepareMessageHtml(source, { allowRemote, proxy: window.echo.imageProxy, inline: urls, palette, darken: !showOriginal }) : null),
    [source, allowRemote, urls, palette, showOriginal],
  );

  // Iframe pooling: unmount off-screen iframes (>500px from viewport) into cached-height placeholders so long
  // threads & SharedThread don't keep dozens of Blink documents + decoded RGBA textures in RAM simultaneously.
  const hostRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: "500px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [prepared]);

  const frame = useFrameHeight(inView ? (prepared?.doc ?? null) : null, messageId);

  useEffect(() => {
    if (prepared) onStats({ trackers: prepared.trackers, heldImages: prepared.heldImages, mismatchedLinks: prepared.mismatchedLinks, darkened: prepared.darkened });
    else onStats({ trackers: 0, heldImages: 0, mismatchedLinks: 0, darkened: null });
  }, [prepared, onStats]);

  // No body yet (or plain-text mail): its text, or the snippet until the body arrives. Never a blank "Loading…".
  if (!source || !prepared) return <PlainText text={body.text ?? text ?? ""} />;
  // Until the frame has laid out, size it from its structure; then it takes its content's full height (no inner scroll).
  const estimate = Math.min(1800, Math.max(prepared.adaptive ? 24 : 120, prepared.heightHint));
  const cachedHeight = frameHeights.get(`${messageId}:${prepared.doc.length}`) ?? null;
  const resolvedHeight = frame.height ?? cachedHeight ?? estimate;
  const look = prepared.adaptive ? "flush" : prepared.darkened ? "page dark" : "page";
  return (
    <div ref={hostRef} className={`mb ${look}`}>
      {inView ? (
        <iframe
          ref={frame.ref}
          title="Message"
          // Same-origin only so the app can measure it; with no allow-scripts nothing in the mail can run.
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          srcDoc={prepared.doc}
          style={{ height: resolvedHeight, visibility: frame.shown ? undefined : "hidden" }}
        />
      ) : (
        <div style={{ height: resolvedHeight }} aria-hidden />
      )}
    </div>
  );
}
