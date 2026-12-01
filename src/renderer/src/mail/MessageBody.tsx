import { useEffect, useMemo, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { prepareMessageHtml } from "../lib/sanitize";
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

export type BodyStats = { trackers: number; heldImages: number; mismatchedLinks: number };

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
  onStats,
}: {
  messageId: Id<"messages">;
  html: string | null;
  text: string | null;
  bodyInStorage: boolean;
  attachments: Att[];
  allowRemote: boolean;
  onStats: (s: BodyStats) => void;
}) {
  const { token } = useMail();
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
  const prepared = useMemo(
    () => (source && !loading ? prepareMessageHtml(source, { allowRemote, proxy: window.echo.imageProxy, inline: urls }) : null),
    [source, loading, allowRemote, urls],
  );

  useEffect(() => {
    if (prepared) onStats({ trackers: prepared.trackers, heldImages: prepared.heldImages, mismatchedLinks: prepared.mismatchedLinks });
    else onStats({ trackers: 0, heldImages: 0, mismatchedLinks: 0 });
  }, [prepared, onStats]);

  if (!source) {
    if (bodyInStorage) return <div className="mb d3">Loading…</div>;
    return <PlainText text={text ?? ""} />;
  }
  if (!prepared) return <div className="mb d3">Loading…</div>;
  // Without same-origin access the frame can't be measured, so size it from its structure and let it scroll beyond that.
  const estimate = Math.min(1800, Math.max(120, prepared.heightHint));
  return (
    <div className="mb">
      <iframe
        title="Message"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={prepared.doc}
        style={{ height: estimate }}
      />
    </div>
  );
}
