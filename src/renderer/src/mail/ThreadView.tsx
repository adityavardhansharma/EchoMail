import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { fileSize, fileTag, initials, longTime, plural, who } from "../lib/format";
import { useMail, type ThreadId } from "../lib/mail";
import { Button } from "../ui/kit";
import { MessageBody, type BodyStats } from "./MessageBody";
import { Glyph } from "./ThreadList";

export type ReplyMode = "reply" | "replyAll" | "forward";
type Thread = NonNullable<ReturnType<typeof useThread>>;
type Message = Thread["messages"][number];
type Attachment = Message["attachments"][number];

const KIND_LABEL: Record<string, string> = { person: "People", newsletter: "Newsletter", record: "Record", update: "Update" };

function useThread(threadId: ThreadId | null) {
  const { token } = useMail();
  return useQuery(api.mail.thread, threadId ? { sessionToken: token, threadId } : "skip");
}

function AttachmentChip({ a }: { a: Attachment }) {
  const { token, say } = useMail();
  const sign = useAction(api.files.signedUrls);
  const dragToken = useRef<string | null>(null);
  const preparing = useRef(false);
  const url = useCallback(async (download: boolean) => {
    const r = await sign({ sessionToken: token, attachmentIds: [a.id], download });
    if (!r.ok) {
      say(r.error);
      return null;
    }
    return r.urls[a.id] ?? null;
  }, [a.id, say, sign, token]);

  if (a.status !== "stored")
    return (
      <span className="att dashed" title="Resend's copy expired before it could be stored.">
        <span className="tg">{fileTag(a.filename, a.contentType)}</span>
        <span className="e1">{a.filename}</span>
        <span className="mono">unavailable</span>
      </span>
    );

  return (
    <span
      className="att"
      draggable
      onPointerEnter={async () => {
        if (dragToken.current || preparing.current) return;
        preparing.current = true;
        const u = await url(true);
        if (u) dragToken.current = await window.echo.files.prepareDrag(u, a.filename);
        preparing.current = false;
      }}
      onDragStart={(e) => {
        if (dragToken.current) {
          e.preventDefault();
          window.echo.files.startDrag(dragToken.current);
        }
      }}
      title={`${a.filename} · ${fileSize(a.size)}`}
    >
      <span className="tg x">{fileTag(a.filename, a.contentType)}</span>
      <button className="e1 border-0 bg-transparent p-0 text-left" onClick={async () => {
        const u = await url(false);
        if (u) window.echo.openExternal(u);
      }}>
        {a.filename}
      </button>
      <span className="mono d3">{fileSize(a.size)}</span>
      <Button
        className="s ghost"
        aria-label={`Save ${a.filename}`}
        onClick={async () => {
          const u = await url(true);
          if (!u) return;
          const r = await window.echo.files.saveAs(u, a.filename);
          if (r.ok) say(r.path ? `Saved to ${r.path}` : "Saved");
          else if (r.error) say(r.error);
        }}
      >
        Save
      </Button>
    </span>
  );
}

function AuthWarning({ m }: { m: Message }) {
  const a = m.auth;
  if (!a || m.direction === "out") return null;
  const failed = [a.spf === "fail" && "SPF", a.dkim === "fail" && "DKIM", a.dmarc === "fail" && "DMARC"].filter(Boolean);
  if (!failed.length) return null;
  return <span className="tg h" title={`Failed ${failed.join(", ")} checks. The sender may not be who they say.`}>Sender not verified</span>;
}

function MessageCard({ m, onReply, loadKey }: { m: Message; onReply: (mode: ReplyMode, id: Id<"messages">) => void; loadKey: number }) {
  const { token, say, attempt } = useMail();
  const allow = useMutation(api.mail.allowImages);
  const [loadImages, setLoadImages] = useState(false);
  const [stats, setStats] = useState<BodyStats>({ trackers: 0, heldImages: 0, mismatchedLinks: 0 });
  const allowRemote = m.imagesAllowed || loadImages;

  // "I" loads images for the open message.
  useEffect(() => {
    if (loadKey > 0) setLoadImages(true);
  }, [loadKey]);

  const files = m.attachments.filter((a) => !a.inline);
  const to = [...m.to, ...m.cc].map((p) => p.address).join(", ");
  return (
    <article className="msg">
      <div className="mh">
        <span className="av">{initials(m.from)}</span>
        <span className="nm">{who(m.from)}</span>
        <span className="mono d3 e1" data-selectable>
          {m.from.address} → {to || "(undisclosed)"}
        </span>
        <AuthWarning m={m} />
        <span className="flex-1" />
        <span className="mono d3 whitespace-nowrap">{longTime(m.date)}</span>
        <Button className="s" keys={["R"]} onClick={() => onReply("reply", m.id)}>
          Reply
        </Button>
      </div>
      {(stats.trackers > 0 || stats.heldImages > 0 || stats.mismatchedLinks > 0) && (
        <div className="strip">
          <i />
          <span className="mono d2 e1 flex-1">
            {[
              stats.trackers > 0 && `${plural(stats.trackers, "tracker")} blocked`,
              !allowRemote && stats.heldImages > 0 && "images held",
              stats.mismatchedLinks > 0 && `${plural(stats.mismatchedLinks, "link")} goes somewhere else`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {!allowRemote && stats.heldImages > 0 && (
            <>
              <Button className="s ghost" title={`Always load images from ${m.from.address}`} onClick={() => attempt(async () => {
                await allow({ sessionToken: token, sender: m.from.address });
                say(`Images from ${m.from.address} will always load`);
              })}>
                Always
              </Button>
              <Button className="s ghost" keys={["I"]} onClick={() => setLoadImages(true)}>
                Load images
              </Button>
            </>
          )}
        </div>
      )}
      <MessageBody
        messageId={m.id}
        html={m.html}
        text={m.text ?? m.snippet}
        bodyInStorage={m.bodyInStorage}
        attachments={m.attachments}
        allowRemote={allowRemote}
        onStats={setStats}
      />
      {files.length > 0 && (
        <div className="atts">
          {files.map((a) => (
            <AttachmentChip key={a.id} a={a} />
          ))}
        </div>
      )}
    </article>
  );
}

export function ThreadView({
  threadId,
  position,
  onReply,
  actions,
  loadImagesKey,
}: {
  threadId: ThreadId;
  position: string;
  onReply: (mode: ReplyMode, messageId: Id<"messages">) => void;
  actions: React.ReactNode;
  loadImagesKey: number;
}) {
  const t = useThread(threadId);
  const { setUnread } = useMail();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);

  // Opening a thread reads it.
  useEffect(() => {
    if (!t?.unread) return;
    const timer = setTimeout(() => void setUnread([t.id], false), 350);
    return () => clearTimeout(timer);
  }, [t?.id, t?.unread, setUnread]);

  useEffect(() => {
    setExpanded(new Set());
    scroller.current?.scrollTo({ top: 0 });
  }, [threadId]);

  if (t === undefined) return <div className="pane" aria-busy />;
  if (t === null) return <div className="pane empty d3">This thread is gone.</div>;

  const last = t.messages[t.messages.length - 1];
  return (
    <div className="pane">
      <div className="ph">
        {actions}
        <span className="flex-1" />
        <span className="mono d3">{position}</span>
        <span className="k">J</span>
        <span className="k">K</span>
      </div>
      <div className="scroll" ref={scroller}>
        <div className="rd">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="tg">
              <Glyph kind={t.kind} />
              {KIND_LABEL[t.kind]}
            </span>
            {last?.recipientAddress && <span className="tg">{last.recipientAddress}</span>}
            {t.starred && <span className="tg">★ Starred</span>}
            {t.folder !== "inbox" && <span className="tg h">{t.folder === "archive" ? "Done" : "In trash"}</span>}
          </div>
          <h1 className="sub" data-selectable>
            {t.subject}
          </h1>
          {t.messages.map((m) => {
            const open = m.id === last.id || m.unread || expanded.has(m.id);
            if (!open)
              return (
                <button key={m.id} className="cm" onClick={() => setExpanded((s) => new Set(s).add(m.id))}>
                  <span className="av">{initials(m.from)}</span>
                  <span className="nm">{who(m.from)}</span>
                  <span className="e1 flex-1">{m.snippet}</span>
                  {m.attachments.some((a) => !a.inline) && <span className="tg">files</span>}
                  <span className="mono d3">{longTime(m.date)}</span>
                </button>
              );
            return <MessageCard key={m.id} m={m} onReply={onReply} loadKey={m.id === last.id ? loadImagesKey : 0} />;
          })}
          {last && (
            <div className="mt-2 flex gap-2 pl-[34px]">
              <Button keys={["R"]} onClick={() => onReply("reply", last.id)}>
                Reply
              </Button>
              <Button keys={["A"]} onClick={() => onReply("replyAll", last.id)}>
                Reply all
              </Button>
              <Button keys={["F"]} onClick={() => onReply("forward", last.id)}>
                Forward
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function lastMessageId(t: { messages: { id: Id<"messages"> }[] } | null | undefined) {
  return t?.messages[t.messages.length - 1]?.id ?? null;
}
export { useThread };
