import { useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { prepareMessageHtml, type Palette } from "../lib/sanitize";
import { useOffline } from "../lib/offline";
import { useMail } from "../lib/mail";

type Att = { id: Id<"attachments">; inline: boolean; contentId: string | null; status: string };

/** Signed links for this message's inline images, refreshed before they expire. */
function useInlineUrls(atts: Att[], needed: boolean) {
  const { token } = useMail();
  const sign = useAction(api.files.signedUrls);
  const ids = useMemo(() => atts.filter((a) => a.inline && a.contentId && a.status === "stored").map((a) => a.id), [atts]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = ids.join(",");
  useEffect(() => {
    if (!needed || !ids.length) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const r = await sign({ sessionToken: token, attachmentIds: ids });
      if (!alive || !r.ok) return;
      const byCid: Record<string, string> = {};
      for (const a of atts) if (a.contentId && r.urls[a.id]) byCid[a.contentId] = r.urls[a.id];
      setUrls(byCid);
      timer = setTimeout(load, Math.max(30_000, r.expiresAt - Date.now() - 20_000));
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needed, token]);
  return { urls, loading: needed && ids.length > 0 && Object.keys(urls).length === 0 };
}

/** The app's live colors (they follow the system theme), so undesigned mail reads like the rest of the app. */
function usePalette(): Palette {
  const read = (): Palette => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
    return { bg: v("--sheet", "#131315"), ink: v("--ink", "#ededef"), soft: v("--ink-soft", "#a0a0a8"), faint: v("--ink-faint", "#7d7d86"), line: v("--edge", "#33333a"), dark: css.colorScheme !== "light" };
  };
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
function useFrameHeight(doc: string | null) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    setHeight(null);
    const frame = ref.current;
    if (!frame || !doc) return;
    let obs: ResizeObserver | undefined;
    const measure = () => {
      const d = frame.contentDocument;
      if (!d?.documentElement) return;
      // Measure the content, not the frame: shrink-wrap the root so a tall frame doesn't report its own height.
      const h = Math.ceil(Math.max(d.body?.scrollHeight ?? 0, d.documentElement.getBoundingClientRect().height));
      if (h > 0) setHeight(h);
    };
    const attach = () => {
      const d = frame.contentDocument;
      if (!d?.documentElement) return;
      measure();
      obs?.disconnect();
      obs = new ResizeObserver(measure);
      obs.observe(d.documentElement);
      if (d.body) obs.observe(d.body);
      for (const img of Array.from(d.images)) if (!img.complete) img.addEventListener("load", measure, { once: true });
    };
    frame.addEventListener("load", attach);
    attach();
    return () => {
      frame.removeEventListener("load", attach);
      obs?.disconnect();
    };
  }, [doc]);
  return { ref, height };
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
  attachments,
  allowRemote,
  showOriginal = false,
  onStats,
}: {
  messageId: Id<"messages">;
  html: string | null;
  text: string | null;
  bodyInStorage: boolean;
  attachments: Att[];
  allowRemote: boolean;
  /** Draw designed mail on its light page even when the app is dark. */
  showOriginal?: boolean;
  onStats: (s: BodyStats) => void;
}) {
  const { token } = useMail();
  const { online } = useOffline();
  const loadBody = useAction(api.files.loadBody);
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => {
    if (!bodyInStorage || html) return;
    let alive = true;
    void loadBody({ sessionToken: token, messageId }).then((r) => alive && r.ok && setStored(r.html));
    return () => {
      alive = false;
    };
  }, [bodyInStorage, html, loadBody, messageId, token]);

  const source = html ?? stored;
  const { urls, loading } = useInlineUrls(attachments, !!source);
  const palette = usePalette();
  const prepared = useMemo(
    () => (source && !loading ? prepareMessageHtml(source, { allowRemote, proxy: window.echo.imageProxy, inline: urls, palette, darken: !showOriginal }) : null),
    [source, loading, allowRemote, urls, palette, showOriginal],
  );

  const frame = useFrameHeight(prepared?.doc ?? null);

  useEffect(() => {
    if (prepared) onStats({ trackers: prepared.trackers, heldImages: prepared.heldImages, mismatchedLinks: prepared.mismatchedLinks, darkened: prepared.darkened });
    else onStats({ trackers: 0, heldImages: 0, mismatchedLinks: 0, darkened: null });
  }, [prepared, onStats]);

  if (!source) {
    // A large body lives in storage; offline, show its text instead of waiting for it.
    if (bodyInStorage && online) return <div className="mb d3">Loading…</div>;
    return <PlainText text={text ?? ""} />;
  }
  if (!prepared) return <div className="mb d3">Loading…</div>;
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
        style={{ height: frame.height ?? estimate }}
      />
    </div>
  );
}
