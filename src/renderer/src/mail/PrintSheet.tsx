// Print or save a thread as PDF, with a live preview of exactly what comes out.
import { useEffect, useMemo, useRef, useState } from "react";
import { useAction, useConvex } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { plural } from "../lib/format";
import { useKeys } from "../lib/keys";
import { useMail, type ThreadId } from "../lib/mail";
import { buildPrintDoc, printName } from "../lib/printDoc";
import { blobUrl } from "../lib/threadData";
import { Button, Kbd } from "../ui/kit";
import { useThread } from "./ThreadView";

type Scope = "thread" | "last";

export function PrintSheet({ threadId, onClose }: { threadId: ThreadId; onClose: () => void }) {
  const { token, say } = useMail();
  const convex = useConvex();
  const t = useThread(threadId);
  const loadBody = useAction(api.files.loadBody);
  const [loaded, setLoaded] = useState<Record<string, { html: string | null; text: string | null }>>({});
  const requested = useRef(new Set<string>());
  const [scope, setScope] = useState<Scope>("thread");
  const [hideQuotes, setHideQuotes] = useState(true);
  const [busy, setBusy] = useState<"pdf" | "paper" | null>(null);
  const imagesAllowed = !!t && t.folder !== "spam" && t.messages.every((m) => m.imagesAllowed);
  const [images, setImages] = useState<boolean | null>(null);
  const withImages = images ?? imagesAllowed;

  // Load any bodies not already inlined in threadMeta: Edge URL / echoblob / loadBody for R2, one-shot mail.body for inline.
  useEffect(() => {
    if (!t) return;
    let alive = true;
    for (const m of t.messages) {
      if (requested.current.has(m.id)) continue;
      if (m.bodyInStorage && !m.html) {
        requested.current.add(m.id);
        void (async () => {
          let html: string | null = null;
          if (m.bodyUrl) {
            const r = await fetch(m.bodyUrl, { credentials: "omit" }).catch(() => null);
            if (r?.ok) html = await r.text();
          }
          if (html === null) {
            const r = await fetch(blobUrl("body", m.id)).catch(() => null);
            if (r?.ok) html = await r.text();
          }
          if (html === null) {
            const r = await loadBody({ sessionToken: token, messageId: m.id }).catch(() => null);
            if (r?.ok) html = r.html;
          }
          if (alive && html !== null) setLoaded((s) => ({ ...s, [m.id]: { html, text: m.text } }));
        })();
      } else if (m.bodyIncluded === false && !m.bodyInStorage) {
        requested.current.add(m.id);
        void convex
          .query(api.mail.body, { sessionToken: token, messageId: m.id })
          .then((b) => alive && b && setLoaded((s) => ({ ...s, [m.id]: { html: b.html, text: b.text } })))
          .catch(() => undefined);
      }
    }
    return () => {
      alive = false;
    };
  }, [t, convex, loadBody, token]);

  const doc = useMemo(() => {
    if (!t) return null;
    const msgs = scope === "last" ? t.messages.slice(-1) : t.messages;
    return buildPrintDoc(
      t.subject,
      msgs.map((m) => ({
        from: m.from,
        to: m.to,
        cc: m.cc,
        date: m.date,
        html: m.html ?? loaded[m.id]?.html ?? null,
        text: m.text ?? loaded[m.id]?.text ?? m.snippet,
        attachments: m.attachments,
      })),
      { hideQuotes, images: withImages, proxy: window.echo.imageProxy },
    );
  }, [t, scope, hideQuotes, withImages, loaded]);

  const name = t ? printName(t.subject, t.lastMessageAt) : "Email";
  const pdf = async () => {
    if (!doc) return;
    setBusy("pdf");
    const r = await window.echo.print.pdf(doc.html, name);
    setBusy(null);
    if (r.ok) {
      onClose();
      say(r.path ? `Saved ${r.path}` : "Saved as PDF");
    } else if (r.error) say(r.error);
  };
  const paper = async () => {
    if (!doc) return;
    setBusy("paper");
    const r = await window.echo.print.paper(doc.html);
    setBusy(null);
    if (r.ok) onClose();
    else if (r.error) say(r.error);
  };

  useKeys(
    {
      Escape: onClose,
      "mod+p": () => void paper(),
      "mod+s": () => void pdf(),
      q: () => setHideQuotes((x) => !x),
      i: () => setImages(!withImages),
      "1": () => setScope("thread"),
      "2": () => setScope("last"),
    },
    { inFields: ["Escape", "mod+p", "mod+s"] },
  );

  const count = t?.messages.length ?? 0;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog print-sheet" role="dialog" aria-label="Print">
        <div className="print-side">
          <div className="flex items-center gap-3">
            <span className="mark" />
            <b className="flex-1 font-semibold">Print or save as PDF</b>
            <span className="k">Esc</span>
          </div>
          <p className="m-0 text-[12.5px] leading-[19px] text-ink-soft">What you see on the right is what comes out: the subject, who wrote when, and each message once. No app name, no account details.</p>

          <div className="flex flex-col gap-2">
            <span className="label m-0">Messages</span>
            <div className="seg self-start">
              <button aria-selected={scope === "thread"} onClick={() => setScope("thread")}>
                Whole thread · {count}
              </button>
              <button aria-selected={scope === "last"} onClick={() => setScope("last")}>
                Latest only
              </button>
            </div>
          </div>

          <button className="print-opt" onClick={() => setHideQuotes((x) => !x)} aria-pressed={hideQuotes}>
            <span className={`sw ${hideQuotes ? "on" : ""}`} />
            <span className="flex flex-1 flex-col gap-0.5 text-left">
              <span className="font-medium">Leave out quoted text</span>
              <span className="text-[12px] text-ink-soft">{doc?.quotesRemoved ? `${plural(doc.quotesRemoved, "quoted copy", "quoted copies")} of earlier messages left out.` : "Replies won't repeat the messages above them."}</span>
            </span>
            <Kbd keys={["Q"]} />
          </button>

          <button className="print-opt" onClick={() => setImages(!withImages)} aria-pressed={withImages} disabled={doc?.images === 0}>
            <span className={`sw ${withImages && doc?.images !== 0 ? "on" : ""}`} />
            <span className="flex flex-1 flex-col gap-0.5 text-left">
              <span className="font-medium">Images</span>
              <span className="text-[12px] text-ink-soft">
                {doc?.images === 0
                  ? "There are no images in these messages."
                  : withImages
                    ? "Loaded through the image proxy, like in the reading pane."
                    : imagesAllowed
                      ? "Left out."
                      : "Off, because images are held for this sender. Turn on to include them."}
              </span>
            </span>
            <Kbd keys={["I"]} />
          </button>

          <span className="flex-1" />
          <div className="flex flex-col gap-2">
            <Button variant="primary" block keys={["Ctrl", "S"]} busy={busy === "pdf"} onClick={() => void pdf()}>
              Save as PDF
            </Button>
            <Button block keys={["Ctrl", "P"]} busy={busy === "paper"} onClick={() => void paper()}>
              Print…
            </Button>
          </div>
          <span className="mono d3 truncate" title={`${name}.pdf`}>
            {name}.pdf
          </span>
        </div>
        <div className="print-preview" aria-label="Preview">
          {doc ? (
            <div className="print-page">
              <iframe title="Print preview" sandbox="" srcDoc={doc.html} />
            </div>
          ) : (
            <div className="d3 p-6">Loading…</div>
          )}
        </div>
      </div>
    </div>
  );
}
