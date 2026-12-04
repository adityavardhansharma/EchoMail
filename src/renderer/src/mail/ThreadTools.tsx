// Thread repair and delivery: rename for yourself, merge and separate, split, what happened to mail you sent, reactions.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { plural, shortTime, who } from "../lib/format";
import { useMail, type ThreadId } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { names } from "./ThreadList";

/** The subject as a heading you can click to rename. Your name for it stays with you; replies keep the real one. */
export function SubjectTitle({ threadId, subject, realSubject, editKey }: { threadId: ThreadId; subject: string; realSubject: string | null; editKey: number }) {
  const { token, say, attempt } = useMail();
  const rename = useMutation(api.threads.rename);
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(subject);
  useEffect(() => {
    if (editKey > 0) (setV(subject), setEditing(true));
  }, [editKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setEditing(false), [threadId]);
  const save = (next: string) =>
    void attempt(async () => {
      const r = await rename({ sessionToken: token, threadId, subject: next });
      setEditing(false);
      const cleared = !next.trim() || next.trim() === (realSubject ?? subject);
      say(cleared ? "Back to the original subject" : "Renamed for you. Replies keep the original subject", () => void rename({ sessionToken: token, threadId, subject: r.previous }).then(() => say("Undone")));
    });
  if (editing)
    return (
      <form
        className="rename"
        onSubmit={(e) => {
          e.preventDefault();
          save(v);
        }}
      >
        <input
          autoFocus
          value={v}
          onChange={(e) => setV(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), e.stopPropagation(), setEditing(false))}
          aria-label="Your name for this thread"
          placeholder={realSubject ?? subject}
        />
        <span className="d3 text-[12px]">
          <Kbd keys={["↵"]} /> save · <Kbd keys={["Esc"]} /> cancel · empty puts the original back
        </span>
      </form>
    );
  return (
    <>
      <h1 className="sub renamable" data-selectable title="Rename for yourself (N)" onDoubleClick={() => (setV(subject), setEditing(true))}>
        {subject}
      </h1>
      {realSubject && (
        <p className="renamed">
          Renamed by you · real subject <span className="d2">“{realSubject}”</span>
          <button className="link" onClick={() => save("")}>
            Put it back
          </button>
        </p>
      )}
    </>
  );
}

/** Threads merged into this one, each with a way to separate it again. */
export function MergedBanner({ threadId, onSeparated }: { threadId: ThreadId; onSeparated?: (id: ThreadId) => void }) {
  const { token, say, attempt } = useMail();
  const merges = useQuery(api.threads.merges, { sessionToken: token, threadId });
  const unmerge = useMutation(api.threads.unmerge);
  if (!merges?.length) return null;
  return (
    <div className="merged">
      {merges.map((m) => (
        <div key={m.id} className="flex items-center gap-2.5">
          <i className="mg" aria-hidden />
          <span className="flex-1 truncate">
            Merged in “{m.subject}” · {plural(m.messages, "message")} · {shortTime(m.at)}
          </span>
          <button
            className="btn s ghost"
            onClick={() =>
              void attempt(async () => {
                const id = await unmerge({ sessionToken: token, mergeId: m.id });
                say(`Separated “${m.subject}” again`);
                onSeparated?.(id);
              })
            }
          >
            Separate again
          </button>
        </div>
      ))}
    </div>
  );
}

/** Pick a thread to merge into the open one. Suggestions first: same subject, then the same people. */
export function MergePicker({ threadId, subject, onClose, onMerged }: { threadId: ThreadId; subject: string; onClose: () => void; onMerged: () => void }) {
  const { token, say, attempt } = useMail();
  const suggested = useQuery(api.threads.candidates, { sessionToken: token, threadId });
  const merge = useMutation(api.threads.merge);
  const unmerge = useMutation(api.threads.unmerge);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [cur, setCur] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 140);
    return () => clearTimeout(t);
  }, [q]);
  const found = useQuery(api.mail.search, debounced ? { sessionToken: token, q: `${debounced} in:all` } : "skip");
  const rows = useMemo(
    () => (debounced ? (found?.results ?? []).map((r) => ({ ...r, why: "" })) : (suggested ?? [])).filter((r) => r.id !== threadId).slice(0, 12),
    [debounced, found, suggested, threadId],
  );
  const pick = rows[Math.min(cur, rows.length - 1)];
  useEffect(() => setCur(0), [debounced]);
  const go = (r: (typeof rows)[number]) =>
    void attempt(async () => {
      const mergeId = await merge({ sessionToken: token, intoId: threadId, fromId: r.id });
      onClose();
      onMerged();
      say(`Merged “${r.subject}” into this thread`, mergeId ? () => void unmerge({ sessionToken: token, mergeId }).then(() => say("Separated again")) : undefined);
    });
  const list = useRef<HTMLDivElement>(null);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex flex-col gap-3" style={{ width: "min(620px, 100%)" }} role="dialog" aria-label="Merge threads">
        <div className="flex items-center gap-3">
          <span className="mark" />
          <b className="flex-1 font-semibold">Merge into “{subject}”</b>
          <span className="k">Esc</span>
        </div>
        <p className="m-0 text-[12.5px] leading-[19px] text-ink-soft">The thread you pick joins this one, messages in date order. Nothing is sent, and you can separate them again any time.</p>
        <div className="inp">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search for another thread"
            aria-label="Search threads"
            onKeyDown={(e) => {
              if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
              else if (e.key === "ArrowDown") (e.preventDefault(), setCur((c) => Math.min(rows.length - 1, c + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setCur((c) => Math.max(0, c - 1)));
              else if (e.key === "Enter" && pick) (e.preventDefault(), go(pick));
            }}
          />
        </div>
        <div className="d3 text-[11.5px]">{debounced ? "Search results" : "Suggested: same subject or the same people"}</div>
        <div className="merge-list" ref={list} role="listbox">
          {rows.map((r, i) => (
            <button key={r.id} role="option" aria-selected={r === pick} className={`merge-row ${r === pick ? "on" : ""}`} onMouseEnter={() => setCur(i)} onClick={() => go(r)}>
              <span className="truncate font-medium">{r.subject}</span>
              <span className="d3 truncate">
                {names(r)} · {plural(r.messageCount, "message")}
              </span>
              {r.why && <span className="tg">{r.why}</span>}
              <span className="mono d3">{shortTime(r.lastMessageAt)}</span>
            </button>
          ))}
          {suggested !== undefined && !rows.length && <div className="d3 p-3">{debounced ? "Nothing matches." : "No likely matches. Search for the thread instead."}</div>}
        </div>
        <div className="flex items-center gap-2 text-[12px] text-ink-faint">
          <Kbd keys={["↑", "↓"]} /> choose · <Kbd keys={["↵"]} /> merge
        </div>
      </div>
    </div>
  );
}

type Delivery = { status: string; at: number; reason?: string; detail?: string } | null;

/** One quiet word for delivered mail; a plain explanation and a fix for mail that didn't arrive. */
export function DeliveryNote({ delivery, to, messageId, direction, onRetry }: { delivery: Delivery; to: string; messageId: Id<"messages">; direction: string; onRetry: (draftId: Id<"drafts">) => void }) {
  const { token, attempt } = useMail();
  const retry = useMutation(api.delivery.retry);
  if (direction !== "out" || !delivery) return null;
  if (delivery.status === "delivered")
    return (
      <span className="dlv" title={`Resend handed it to the receiving server at ${new Date(delivery.at).toLocaleString()}. Whether it was opened isn't tracked.`}>
        delivered {shortTime(delivery.at)}
      </span>
    );
  return (
    <div className="bounce">
      <span className="h-2 w-2 flex-none rotate-45 bg-ink" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span>
          <b className="font-semibold">{delivery.status === "complained" ? "Marked as spam by the recipient." : `Didn't arrive at ${to}.`}</b> <span className="text-ink-soft">{delivery.reason}</span>
        </span>
        {delivery.detail && (
          <span className="mono d3 truncate" title={delivery.detail} data-selectable>
            {delivery.detail}
          </span>
        )}
      </div>
      {delivery.status === "bounced" && (
        <Button className="s" onClick={() => void attempt(async () => onRetry(await retry({ sessionToken: token, messageId })))}>
          Fix and send again
        </Button>
      )}
    </div>
  );
}

/** Reactions under the message they react to, grouped by emoji. */
export function Reactions({ list }: { list: { emoji: string; from: { name?: string; address: string }; date: number }[] }) {
  if (!list.length) return null;
  const groups = new Map<string, string[]>();
  for (const r of list) groups.set(r.emoji, [...(groups.get(r.emoji) ?? []), who(r.from)]);
  return (
    <div className="reactions">
      {[...groups].map(([emoji, people]) => (
        <span key={emoji} className="reaction" title={`${people.join(", ")} reacted ${emoji}`}>
          <span className="emoji">{emoji}</span>
          <span>{people.length > 2 ? `${people.slice(0, 2).join(", ")} +${people.length - 2}` : people.join(", ")}</span>
        </span>
      ))}
    </div>
  );
}

/** "Split from here": this message and everything after it become their own thread. */
export function useSplit() {
  const { token, say, attempt } = useMail();
  const split = useMutation(api.threads.split);
  const merge = useMutation(api.threads.merge);
  return (messageId: Id<"messages">, threadId: ThreadId) =>
    attempt(async () => {
      const fresh = await split({ sessionToken: token, messageId });
      say("Split into a new thread", () => void merge({ sessionToken: token, intoId: threadId, fromId: fresh, remember: false }).then(() => say("Joined back together")));
      return fresh;
    });
}
