import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { isPrepared, prepareMessageHtml, type Palette } from "../lib/sanitize";
import { useMail } from "../lib/mail";
import { blobUrl, useBody, useHelper } from "../lib/threadData";

type Att = { id: Id<"attachments">; inline: boolean; contentId: string | null; status: string };

/**
 * Where this message's inline images come from. With the native helper: the local cache (echoblob:), so no
 * signing round trip and nothing expires. Without it: signed links, refreshed before they expire. Never blocks
 * the body for good: a failed signing shows the mail without those images.
 */
function useInlineUrls(atts: Att[], needed: boolean) {
  const { token } = useMail();
  const helper = useHelper();
  const sign = useAction(api.files.signedUrls);
  const ids = useMemo(() => atts.filter((a) => a.inline && a.contentId && a.status === "stored").map((a) => a.id), [atts]);
  const cached = useMemo(() => {
    if (!helper) return null;
    const byCid: Record<string, string> = {};
    for (const a of atts) if (a.inline && a.contentId && a.status === "stored") byCid[a.contentId] = blobUrl("att", a.id);
    return byCid;
  }, [helper, atts]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [settled, setSettled] = useState(false);
  const key = ids.join(",");
  useEffect(() => {
    if (helper !== false || !needed || !ids.length) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await sign({ sessionToken: token, attachmentIds: ids });
        if (!alive) return;
        if (r.ok) {
          const byCid: Record<string, string> = {};
          for (const a of atts) if (a.contentId && r.urls[a.id]) byCid[a.contentId] = r.urls[a.id];
          setUrls((old) => (JSON.stringify(Object.keys(old).sort()) === JSON.stringify(Object.keys(byCid).sort()) && Object.keys(old).length ? old : byCid));
          timer = setTimeout(load, Math.max(30_000, r.expiresAt - Date.now() - 20_000));
        }
      } catch {
        /* offline or failed: show the mail without these images */
      } finally {
        if (alive) setSettled(true);
      }
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needed, token, helper]);
  if (cached) return { urls: cached, loading: false };
  return { urls, loading: needed && ids.length > 0 && (helper === null || (!settled && Object.keys(urls).length === 0)) };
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
  /** False when the thread came without bodies (mail.threadMeta): the body is fetched (and cached) here. */
  bodyIncluded?: boolean;
  attachments: Att[];
  allowRemote: boolean;
  /** Draw designed mail on its light page even when the app is dark. */
  showOriginal?: boolean;
  onStats: (s: BodyStats) => void;
}) {
  const body = useBody({ messageId, html, text, bodyInStorage, bodyIncluded });
  const source = body.html;
  const { urls, loading } = useInlineUrls(attachments, !!source);
  const palette = usePalette();
  const prepared = useMemo(
    () => (source && !loading ? prepareMessageHtml(source, { allowRemote, proxy: window.echo.imageProxy, inline: urls, palette, darken: !showOriginal }) : null),
    [source, loading, allowRemote, urls, palette, showOriginal],
  );

  const frame = useFrameHeight(prepared?.doc ?? null, messageId);

  useEffect(() => {
    if (prepared) onStats({ trackers: prepared.trackers, heldImages: prepared.heldImages, mismatchedLinks: prepared.mismatchedLinks, darkened: prepared.darkened });
    else onStats({ trackers: 0, heldImages: 0, mismatchedLinks: 0, darkened: null });
  }, [prepared, onStats]);

  // No body yet (or plain-text mail): its text, or the snippet until the body arrives. Never a blank "Loading…".
  if (!source || !prepared) return <PlainText text={body.text ?? text ?? ""} />;
  // Until the frame has laid out, size it from its structure; then it takes its content's full height (no inner scroll).
  const estimate = Math.min(1800, Math.max(prepared.adaptive ? 24 : 120, prepared.heightHint));
  const look = prepared.adaptive ? "flush" : prepared.darkened ? "page dark" : "page";
  return (
    <div className={`mb ${look}`}>
      <iframe
        ref={frame.ref}
        title="Message"
        // Same-origin only so the app can measure it; with no allow-scripts nothing in the mail can run.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={prepared.doc}
        style={{ height: frame.height ?? estimate, visibility: frame.shown ? undefined : "hidden" }}
      />
    </div>
  );
}
