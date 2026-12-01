// Shared inboxes: the team view of one address (status tabs, assignee, notes, who's here) and Settings › Team.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, initials, longTime, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote, Kbd } from "../ui/kit";
import { MessageCard, type ReplyMode } from "./ThreadView";
import { Glyph, names } from "./ThreadList";

type View = "open" | "mine" | "unassigned" | "pending" | "done";
const VIEWS: { v: View; label: string }[] = [
  { v: "open", label: "Open" },
  { v: "mine", label: "Mine" },
  { v: "unassigned", label: "Unassigned" },
  { v: "pending", label: "Pending" },
  { v: "done", label: "Done" },
];
const STATUS_WORD = { open: "Open", pending: "Pending", done: "Done" } as const;

function SharedThread({ threadId, onReply, onStatus }: { threadId: Id<"threads">; onReply: (mode: ReplyMode) => void; onStatus: (s: "open" | "pending" | "done") => void }) {
  const { token, attempt, say } = useMail();
  const t = useQuery(api.shared.thread, { sessionToken: token, threadId });
  const assign = useMutation(api.shared.assign);
  const addNote = useMutation(api.shared.addNote);
  const removeNote = useMutation(api.shared.removeNote);
  const heartbeat = useMutation(api.shared.heartbeat);
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);

  // Presence: say we're here every 10 s, and that we left.
  useEffect(() => {
    const beat = () => void heartbeat({ sessionToken: token, threadId, state: "viewing" }).catch(() => undefined);
    beat();
    const id = setInterval(beat, 10_000);
    return () => {
      clearInterval(id);
      void heartbeat({ sessionToken: token, threadId, state: "gone" }).catch(() => undefined);
    };
  }, [heartbeat, threadId, token]);

  if (t === undefined) return <div className="pane" aria-busy />;
  if (t === null) return <div className="pane empty d3">This thread is gone, or you're no longer on this inbox.</div>;
  const canWrite = t.role !== "viewer";
  const last = t.messages[t.messages.length - 1];
  return (
    <div className="pane">
      <div className="ph">
        {canWrite && (
          <div className="seg">
            {(["open", "pending", "done"] as const).map((s, i) => (
              <button key={s} aria-selected={t.teamStatus === s} onClick={() => onStatus(s)} title={`${STATUS_WORD[s]} (${i + 1})`}>
                {STATUS_WORD[s]}
              </button>
            ))}
          </div>
        )}
        <span className="relative">
          <Button className="s" keys={["A"]} disabled={!canWrite} onClick={() => setPicking((p) => !p)}>
            {t.assignee ? `@${t.assignee}` : "Assign"}
          </Button>
          {picking && (
            <div className="menu" style={{ top: 30, left: 0 }} role="listbox">
              <button
                onClick={() => {
                  setPicking(false);
                  void attempt(() => assign({ sessionToken: token, threadId, assigneeId: null })).then(() => say("Unassigned"));
                }}
              >
                <span className="flex-1">Nobody</span>
              </button>
              {t.team.map((m) => (
                <button
                  key={m.userId}
                  aria-selected={t.assigneeId === m.userId}
                  onClick={() => {
                    setPicking(false);
                    void attempt(() => assign({ sessionToken: token, threadId, assigneeId: m.userId })).then(() => say(m.userId === t.me ? "Assigned to you" : `Assigned to ${m.username}`));
                  }}
                >
                  <span className="av">{m.username.slice(0, 2)}</span>
                  <span className="flex-1">{m.userId === t.me ? `${m.username} (you)` : m.username}</span>
                  <span className="d3">{m.role}</span>
                </button>
              ))}
            </div>
          )}
        </span>
        <span className="flex-1" />
        {t.presence.map((p) => (
          <span key={p.username} className={`tg ${p.state === "replying" ? "x" : "h"}`} title={`${p.username} is ${p.state}`}>
            <span className="h-1.5 w-1.5 rounded-full bg-ink" />
            {p.username} {p.state === "replying" ? "replying" : "viewing"}
          </span>
        ))}
      </div>
      <div className="scroll">
        <div className="rd">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="tg">
              <Glyph kind={t.kind} />
              {t.teamStatus === "open" ? "Open" : STATUS_WORD[t.teamStatus]}
            </span>
            {t.labels.map((l) => (
              <span key={l} className="tg x">
                {l}
              </span>
            ))}
            {t.role === "viewer" && <span className="tg h">view only</span>}
          </div>
          <h1 className="sub" data-selectable>
            {t.subject}
          </h1>
          {t.messages.map((m) => (
            <MessageCard key={m.id} m={m} onReply={() => onReply("reply")} loadKey={0} kind={t.kind} />
          ))}
          {canWrite && last && (
            <div className="mt-2 flex gap-2 pl-[34px]">
              <Button keys={["R"]} onClick={() => onReply("reply")}>
                Reply
              </Button>
              <Button keys={["Shift", "R"]} onClick={() => onReply("replyAll")}>
                Reply all
              </Button>
              <Button keys={["F"]} onClick={() => onReply("forward")}>
                Forward
              </Button>
            </div>
          )}
          <section className="mt-8 max-w-[720px] border-t border-dashed border-edge pt-4 sm:ml-[34px]">
            <div className="mb-2 flex items-center gap-2">
              <b className="text-[12.5px] font-semibold">Internal notes</b>
              <span className="d3 text-[12px]">only the team sees these</span>
            </div>
            {t.notes.map((n) => (
              <div key={n.id} className="mb-2 flex gap-2.5">
                <span className="av">{n.author.slice(0, 2)}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <b className="text-[12.5px] font-semibold">{n.author}</b>
                    <span className="mono d3">{longTime(n.at)}</span>
                    {n.mine && (
                      <button className="d3 ml-auto border-0 bg-transparent p-0 text-[11px]" onClick={() => void attempt(() => removeNote({ sessionToken: token, noteId: n.id }))}>
                        delete
                      </button>
                    )}
                  </div>
                  <div className="text-[13px] leading-[20px] whitespace-pre-wrap" data-selectable>
                    {n.body}
                  </div>
                </div>
              </div>
            ))}
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void attempt(async () => {
                  await addNote({ sessionToken: token, threadId, body: note });
                  setNote("");
                });
              }}
            >
              <textarea
                className="plain"
                style={{ minHeight: 44 }}
                placeholder="Note for the team…"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) (e.preventDefault(), (e.currentTarget.form as HTMLFormElement).requestSubmit());
                }}
              />
              <Button type="submit" className="s" keys={["Ctrl", "↵"]} disabled={!note.trim()}>
                Add
              </Button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}

/** One shared inbox: Open / Mine / Unassigned / Pending / Done, the thread on the right. */
export function SharedInboxScreen({ addressId, onCompose }: { addressId: Id<"addresses">; onCompose: (draftId: Id<"drafts">, threadId: Id<"threads">) => void }) {
  const { token, attempt, say } = useMail();
  const [view, setView] = useState<View>("open");
  const [cursor, setCursor] = useState(0);
  const data = useQuery(api.shared.list, { sessionToken: token, addressId, view });
  const setStatus = useMutation(api.shared.setStatus);
  const startReply = useMutation(api.shared.startReply);
  const assign = useMutation(api.shared.assign);
  const me = useQuery(api.sessions.me, { sessionToken: token });
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const cur = rows[Math.min(cursor, Math.max(0, rows.length - 1))];
  useEffect(() => setCursor(0), [view, addressId]);
  const canWrite = data?.role !== "viewer";

  const status = (s: "open" | "pending" | "done") =>
    cur &&
    canWrite &&
    void attempt(() => setStatus({ sessionToken: token, threadIds: [cur.id], status: s })).then(() => say(s === "done" ? "Done for the team" : s === "pending" ? "Pending: waiting on them" : "Open again"));
  const reply = (mode: ReplyMode) => cur && canWrite && void attempt(() => startReply({ sessionToken: token, threadId: cur.id, mode })).then((id) => id && onCompose(id, cur.id));
  useKeys({
    j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    e: () => status("done"),
    p: () => status("pending"),
    o: () => status("open"),
    r: () => reply("reply"),
    "shift+r": () => reply("replyAll"),
    f: () => reply("forward"),
    i: () => cur && canWrite && me && void attempt(() => assign({ sessionToken: token, threadId: cur.id, assigneeId: me.userId })).then(() => say("Assigned to you")),
    Tab: () => setView((v) => VIEWS[(VIEWS.findIndex((x) => x.v === v) + 1) % VIEWS.length].v),
  });

  if (data === null) return <div className="pane empty d3">You're not on this inbox anymore.</div>;
  return (
    <div className="panes">
      <div className="pane list">
        <div className="tabs">
          {VIEWS.map((x) => (
            <button key={x.v} className={`tab ${view === x.v ? "on" : ""}`} onClick={() => setView(x.v)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="scroll pt-1.5" role="listbox">
          {rows.map((r, i) => (
            <button key={r.id} className={["r", r.unread && "u", i === cursor && "cur", r.id === cur?.id && "sel"].filter(Boolean).join(" ")} onClick={() => setCursor(i)}>
              <Glyph kind={r.kind} />
              <div className="a">
                <span className="f">{names(r)}</span>
                {r.messageCount > 1 && <span className="mono d3">{r.messageCount}</span>}
                {r.assignee ? <span className="tg">@{r.assignee}</span> : view !== "done" && <span className="tg h">unassigned</span>}
                <span className="mono d3 t">{shortTime(r.lastMessageAt)}</span>
              </div>
              <div className="b">
                <b>{r.subject}</b> <span>— {r.snippet}</span>
              </div>
            </button>
          ))}
          {data && !rows.length && <div className="p-6 d3">{view === "mine" ? "Nothing assigned to you." : view === "done" ? "Nothing done yet." : "Nothing here. New mail to this address shows up live."}</div>}
        </div>
      </div>
      {cur ? <SharedThread key={cur.id} threadId={cur.id} onReply={reply} onStatus={(s) => status(s)} /> : <div className="pane empty d3">{data ? "Pick a thread." : ""}</div>}
    </div>
  );
}

export const SHARED_HINTS: [string[], string][] = [
  [["E"], "done"],
  [["P"], "pending"],
  [["I"], "take it"],
  [["R"], "reply"],
  [["Tab"], "next view"],
];
