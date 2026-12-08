import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePaneEntrance } from "../lib/motion";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { fileSize, fileTag, initials, longTime, plural, who } from "../lib/format";
import { useMail, type ThreadId } from "../lib/mail";
import { useHelper, useThread } from "../lib/threadData";
import { Button } from "../ui/kit";
import { MessageBody, type BodyStats } from "./MessageBody";
import { Glyph } from "./ThreadList";
import { DeliveryNote, MergedBanner, Reactions, SubjectTitle, useSplit } from "./ThreadTools";
import { HighlightCard } from "./Highlights";

export type ReplyMode = "reply" | "replyAll" | "forward";
type Thread = NonNullable<ReturnType<typeof useThread>>;
export type Message = Thread["messages"][number];
type Attachment = Message["attachments"][number];

const KIND_LABEL: Record<string, string> = { person: "People", newsletter: "Newsletter", record: "Record", update: "Update" };
const FOLDER_TAG: Record<string, string> = { archive: "Done", trash: "In trash", later: "Reply later", aside: "Set aside", screener: "In the Screener", spam: "Spam" };


/** Attachments under this size are made ready for dragging out as soon as the pointer is over them. */
const DRAG_READY_BYTES = 5 * 1024 * 1024;

function AttachmentChip({ a }: { a: Attachment }) {
  const { token, say } = useMail();
  const helper = useHelper(!a.url && !a.downloadUrl);
  const sign = useAction(api.files.signedUrls);
  const dragToken = useRef<string | null>(null);
  const preparing = useRef(false);
  const url = useCallback(async (download: boolean) => {
    const direct = download ? a.downloadUrl : a.url;
    if (direct) return direct;
    const r = await sign({ sessionToken: token, attachmentIds: [a.id], download });
    if (!r.ok) {
      say(r.error);
      return null;
    }
    return r.urls[a.id] ?? null;
  }, [a.id, a.url, a.downloadUrl, say, sign, token]);

  async function prepare() {
    if (dragToken.current || preparing.current) return;
    preparing.current = true;
    try {
      if (a.downloadUrl) {
        dragToken.current = await window.echo.files.prepareDrag(a.downloadUrl, a.filename);
      } else {
        if (helper) dragToken.current = await window.echo.files.prepareDragAttachment(a.id, a.filename);
        if (!dragToken.current) {
          const u = await url(true);
          if (u) dragToken.current = await window.echo.files.prepareDrag(u, a.filename);
        }
      }
    } finally {
      preparing.current = false;
    }
  }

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
      // A drag needs a real file at dragstart. Small files get ready on hover; big ones only once the button is
      // pressed (hovering must never download 60 MB). With the helper it's a cached copy after the first time.
      onPointerEnter={() => void (a.size <= DRAG_READY_BYTES && prepare())}
      onPointerDown={() => void prepare()}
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
          let r = a.downloadUrl
            ? await window.echo.files.saveAs(a.downloadUrl, a.filename)
            : helper
              ? await window.echo.files.saveAttachment(a.id, a.filename)
              : null;
          if (!r || r.error === "unavailable") {
            const u = await url(true);
            if (!u) return;
            r = await window.echo.files.saveAs(u, a.filename);
          }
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

function InviteCard({ m }: { m: Message }) {
  const { token, say } = useMail();
  const respond = useAction(api.mailActions.respondInvite);
  const sign = useAction(api.files.signedUrls);
  const [busy, setBusy] = useState<string | null>(null);
  const inv = m.invite!;
  const ics = m.attachments.find((a) => /calendar/i.test(a.contentType) || /\.ics$/i.test(a.filename));
  const when = inv.start
    ? inv.allDay
      ? new Date(inv.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
      : `${longTime(inv.start)}${inv.end ? ` – ${new Date(inv.end).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`
    : "No time given";
  const answer = async (a: "ACCEPTED" | "TENTATIVE" | "DECLINED") => {
    setBusy(a);
    let r = await respond({ sessionToken: token, messageId: m.id, answer: a });
    if (!r.ok && "needsConfirm" in r && r.needsConfirm) {
      if (window.confirm(`Your answer goes to ${r.organizer}. Send anyway?`)) {
        r = await respond({ sessionToken: token, messageId: m.id, answer: a, confirmed: true });
      } else {
        setBusy(null);
        return;
      }
    }
    setBusy(null);
    say(r.ok ? `Told ${inv.organizer ?? m.from.address}: ${a.toLowerCase()}` : r.error);
  };
  if (inv.method === "CANCEL")
    return (
      <div className="card mt-3 ml-0 flex max-w-[720px] items-center gap-3 px-4 py-3 md:ml-[34px]">
        <span className="st bad" />
        <span className="flex-1">
          <b className="font-semibold">Cancelled:</b> {inv.summary}
        </span>
      </div>
    );
  return (
    <div className="card kx mt-3 ml-0 flex max-w-[720px] flex-col gap-3 px-4 py-3.5 md:ml-[34px]">
      <div className="flex items-start gap-3">
        <span className="tg x mono">ICS</span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <b className="font-semibold">{inv.summary}</b>
          <span className="mono d2">{when}</span>
          {inv.location && <span className="d3">{inv.location}</span>}
        </div>
        {inv.response && <span className="tg">{inv.response.toLowerCase()}</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="s" variant={inv.response === "ACCEPTED" ? "primary" : undefined} keys={["Y"]} busy={busy === "ACCEPTED"} onClick={() => void answer("ACCEPTED")}>
          Accept
        </Button>
        <Button className="s" busy={busy === "TENTATIVE"} onClick={() => void answer("TENTATIVE")}>
          Maybe
        </Button>
        <Button className="s" keys={["N"]} busy={busy === "DECLINED"} onClick={() => void answer("DECLINED")}>
          Decline
        </Button>
        {ics && (
          <Button
            className="s ghost"
            onClick={async () => {
              const r = await sign({ sessionToken: token, attachmentIds: [ics.id], download: true });
              if (r.ok && r.urls[ics.id]) {
                const saved = await window.echo.files.saveAs(r.urls[ics.id], `${inv.summary.replace(/[^\w .-]/g, "").slice(0, 60) || "event"}.ics`);
                if (saved.ok) say("Saved. Open the file to add it to your calendar.");
              }
            }}
          >
            Add to calendar
          </Button>
        )}
      </div>
    </div>
  );
}

export function MessageCard({
  m,
  onReply,
  loadKey,
  kind,
  replyHere = true,
  onSplit,
  onRetry,
}: {
  m: Message;
  onReply: (mode: ReplyMode, id: Id<"messages">) => void;
  loadKey: number;
  kind: string;
  /** Start a new thread at this message (not offered on the first one). */
  onSplit?: () => void;
  /** A bounced message: open the draft made to fix and resend it. */
  onRetry?: (draftId: Id<"drafts">) => void;
  /** The last message gets the reply bar under the thread instead, so it skips its own button. */
  replyHere?: boolean;
}) {
  const { token, say, attempt } = useMail();
  const allow = useMutation(api.mail.allowImages);
  const unsubscribe = useAction(api.mailActions.unsubscribe);
  const [unsubbing, setUnsubbing] = useState(false);
  const [loadImages, setLoadImages] = useState(false);
  const [stats, setStats] = useState<BodyStats>({ trackers: 0, heldImages: 0, mismatchedLinks: 0, darkened: null });
  const [showOriginal, setShowOriginal] = useState(false);
  const allowRemote = kind !== "spam" && (m.imagesAllowed || loadImages);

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
        {m.sentBy && <span className="tg h">by {m.sentBy}</span>}
        <span className="mono d3 e1" data-selectable>
          {m.from.address} → {to || "(undisclosed)"}
        </span>
        <AuthWarning m={m} />
        {m.delivery?.status === "delivered" && <DeliveryNote delivery={m.delivery} to={to} messageId={m.id} direction={m.direction} onRetry={() => undefined} />}
        <span className="flex-1" />
        {onSplit && (
          <Button className="s ghost split-btn" title="Start a new thread at this message. Everything after it moves too." onClick={onSplit}>
            Split from here
          </Button>
        )}
        {(stats.darkened === "auto" || showOriginal) && (
          <Button
            className="s ghost"
            title={showOriginal ? "Draw this message in dark colors" : "This message was recolored for dark mode. Show it as sent"}
            onClick={() => setShowOriginal((v) => !v)}
          >
            {showOriginal ? "Dark" : "Original"}
          </Button>
        )}
        <span className="mono d3 whitespace-nowrap">{longTime(m.date)}</span>
        {replyHere && (
          <Button className="s ghost" title="Reply to this message" onClick={() => onReply("reply", m.id)}>
            Reply
          </Button>
        )}
      </div>
      {m.delivery && m.delivery.status !== "delivered" && <DeliveryNote delivery={m.delivery} to={to} messageId={m.id} direction={m.direction} onRetry={(id) => onRetry?.(id)} />}
      {m.unsubscribe && m.direction === "in" && (kind === "newsletter" || !!m.listId) && (
        <div className="strip">
          <i />
          <span className="mono d2 e1 flex-1">{m.unsubscribedAt ? "unsubscribed" : "mailing list"}</span>
          {!m.unsubscribedAt && (
            <Button
              className="s ghost"
              keys={["U"]}
              busy={unsubbing}
              data-unsubscribe={m.id}
              onClick={async () => {
                setUnsubbing(true);
                let r = await unsubscribe({ sessionToken: token, messageId: m.id });
                if (r.ok && r.how === "confirm") {
                  if (window.confirm(`Send an unsubscribe email to ${r.to}?`)) {
                    r = await unsubscribe({ sessionToken: token, messageId: m.id, confirmed: true });
                  } else {
                    setUnsubbing(false);
                    return;
                  }
                }
                setUnsubbing(false);
                if (!r.ok) say(r.error);
                else if (r.how === "open") {
                  window.echo.openExternal(r.url);
                  say("Opened the sender's unsubscribe page in your browser");
                } else say(r.how === "one-click" ? "Unsubscribed" : "Unsubscribe request sent");
              }}
            >
              Unsubscribe
            </Button>
          )}
        </div>
      )}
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
      {m.invite && <InviteCard m={m} />}
      <MessageBody
        messageId={m.id}
        html={m.html}
        text={m.text ?? m.snippet}
        bodyInStorage={m.bodyInStorage}
        bodyUrl={m.bodyUrl}
        bodyIncluded={m.bodyIncluded}
        attachments={m.attachments}
        allowRemote={allowRemote}
        showOriginal={showOriginal}
        onStats={setStats}
      />
      <Reactions list={m.reactions} />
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
  onKind,
  onSearch,
  onPrint,
  renameKey = 0,
  onCompose,
  onOpenThread,
  preview,
  direction = 0,
}: {
  /** Where the thread came from: 1 the next one down (j), -1 the one above (k), 0 elsewhere. */
  direction?: -1 | 0 | 1;
  threadId: ThreadId;
  position: string;
  onReply: (mode: ReplyMode, messageId: Id<"messages">) => void;
  actions: React.ReactNode;
  loadImagesKey: number;
  onKind?: () => void;
  onSearch?: (q: string) => void;
  onPrint?: () => void;
  /** Bumped by the N key: start renaming. */
  renameKey?: number;
  /** Open a draft (e.g. a bounced message to fix and resend). */
  onCompose?: (draftId: Id<"drafts">) => void;
  /** After a split or a separated merge, go to the thread that was created. */
  onOpenThread?: (id: ThreadId) => void;
  /** The list row, drawn while the thread itself is on its way (never a blank pane). */
  preview?: { subject: string; snippet: string; participants: { name?: string; address: string }[]; lastMessageAt: number } | null;
}) {
  const t = useThread(threadId);
  const split = useSplit();
  const { setUnread, spam, labels: setLabels } = useMail();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);

  // Opening a thread reads it.
  useEffect(() => {
    if (!t?.unread) return;
    const timer = setTimeout(() => void setUnread([t.id], false), 350);
    return () => clearTimeout(timer);
  }, [t?.id, t?.unread, setUnread]);

  // Before paint: the new thread is never drawn at the old one's scroll position, then it settles in (lib/motion).
  useLayoutEffect(() => setExpanded(new Set()), [threadId]);
  usePaneEntrance(scroller, threadId, direction);

  // Which messages start open, decided once per opened thread: the latest and the first unread one. Every unread
  // message used to open (an iframe and a body fetch each) and then close again a moment later, when opening the
  // thread marked it read. The rest show as one-line rows and open on click.
  const openAtStart = useRef<{ threadId: string; first: string | null } | null>(null);
  if (t && openAtStart.current?.threadId !== t.id) openAtStart.current = { threadId: t.id, first: t.messages.find((m) => m.unread)?.id ?? null };

  if (t === undefined)
    return (
      <div className="pane" aria-busy>
        <div className="ph">
          {actions}
          <span className="flex-1" />
          <span className="mono d3">{position}</span>
          <span className="k">J</span>
          <span className="k">K</span>
        </div>
        {preview && (
          <div className="scroll" ref={scroller}>
            <div className="rd">
              <h1 className="sub" data-selectable>
                {preview.subject}
              </h1>
              <div className="cm" aria-hidden>
                <span className="av">{initials(preview.participants[0] ?? { address: "?" })}</span>
                <span className="nm">{preview.participants[0] ? who(preview.participants[0]) : ""}</span>
                <span className="e1 flex-1">{preview.snippet}</span>
                <span className="mono d3">{longTime(preview.lastMessageAt)}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    );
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
            <button className="tg" onClick={onKind} title="Move to another category (M)">
              <Glyph kind={t.kind} />
              {KIND_LABEL[t.kind]}
            </button>
            {t.alias ? (
              <button className="tg" title={`Arrived on the alias for ${t.alias.label}`} onClick={() => onSearch?.(`alias:${t.alias!.address} in:all`)}>
                <span className="mono">{t.alias.address.split("@")[0]}</span> · {t.alias.label}
              </button>
            ) : (
              last?.recipientAddress && <span className="tg">{last.recipientAddress}</span>
            )}
            {t.starred && <span className="tg">★ Pinned</span>}
            {t.noReply && <span className="tg h">No reply yet</span>}
            {t.bounced && <span className="tg h">Didn't arrive</span>}
            {t.snoozedUntil && t.folder === "snoozed" && <span className="tg h">Back {longTime(t.snoozedUntil)}</span>}
            {t.folder !== "inbox" && t.folder !== "snoozed" && <span className="tg h">{FOLDER_TAG[t.folder] ?? t.folder}</span>}
            {t.labels.map((l) => (
              <span key={l} className="tg x">
                <button className="border-0 bg-transparent p-0" onClick={() => onSearch?.(`label:"${l}" in:all`)}>
                  {l}
                </button>
                <button className="border-0 bg-transparent p-0 d3" aria-label={`Remove label ${l}`} onClick={() => void setLabels([t.id], [], [l])}>
                  ×
                </button>
              </span>
            ))}
          </div>
          {t.alias?.leak && t.alias.on && (
            <div className="mt-3 flex max-w-[760px] items-center gap-3 rounded-[10px] border border-dashed border-edge px-3.5 py-2.5 text-[12.5px]">
              <span className="flex-1">
                <b className="font-semibold">This alias may have leaked.</b>{" "}
                <span className="text-ink-soft">
                  It was made for {t.alias.label}, but {t.alias.leak.domains.slice(0, 3).join(", ")} wrote to it too. Turn it off under Aliases.
                </span>
              </span>
            </div>
          )}
          {t.folder === "spam" && (
            <div className="mt-3 flex max-w-[760px] flex-wrap items-center gap-3 rounded-[10px] border border-edge bg-raised px-3.5 py-2.5">
              <span className="h-2 w-2 rotate-45 bg-ink" aria-hidden />
              <span className="flex-1 text-[12.5px]">
                <b className="font-semibold">In Spam.</b>{" "}
                <span className="text-ink-soft">{t.messages.find((x) => x.spam)?.spam?.reasons.join(" · ") || "You or a block list put it here."} Images stay off.</span>
              </span>
              <Button className="s" onClick={() => void spam([t.id], false)}>
                Not spam
              </Button>
            </div>
          )}
          <SubjectTitle threadId={t.id} subject={t.subject} realSubject={t.realSubject} editKey={renameKey} />
          {t.hasMerges && <MergedBanner threadId={t.id} onSeparated={onOpenThread} />}
          {(() => {
            const h = [...t.messages].reverse().find((m) => m.highlight)?.highlight;
            return h ? <HighlightCard h={h} /> : null;
          })()}
          {t.messages.map((m) => {
            const open = m.id === last.id || m.id === openAtStart.current?.first || expanded.has(m.id);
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
            return (
              <MessageCard
                key={m.id}
                m={m}
                onReply={onReply}
                loadKey={m.id === last.id ? loadImagesKey : 0}
                kind={t.folder === "spam" ? "spam" : t.kind}
                replyHere={m.id !== last.id}
                onSplit={m.id !== t.messages[0].id ? () => void split(m.id, t.id).then((id) => id && onOpenThread?.(id)) : undefined}
                onRetry={onCompose}
              />
            );
          })}
          {last && (
            <div className="reply-bar">
              <Button keys={["R"]} onClick={() => onReply("reply", last.id)}>
                Reply
              </Button>
              <Button keys={["Shift", "R"]} onClick={() => onReply("replyAll", last.id)}>
                Reply all
              </Button>
              <Button keys={["F"]} onClick={() => onReply("forward", last.id)}>
                Forward
              </Button>
              {onPrint && (
                <>
                  <span className="flex-1" />
                  <Button variant="ghost" keys={["Ctrl", "P"]} onClick={onPrint} title="Print or save as PDF">
                    Print
                  </Button>
                </>
              )}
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
export { useThread } from "../lib/threadData";
