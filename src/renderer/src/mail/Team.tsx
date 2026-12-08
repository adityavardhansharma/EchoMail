// Shared inboxes: the team view of one address (status tabs, assignee, notes, who's here) and Settings › Team.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useQuery as useCachedQuery } from "convex-helpers/react/cache";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, initials, longTime, plural, shortTime, who } from "../lib/format";
import { useKeys, useVisibleInterval } from "../lib/keys";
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
  // Separate presence subscription + body-free threadMeta: 10s heartbeats no longer re-send message bodies!
  const t = useCachedQuery(api.shared.threadMeta, { sessionToken: token, threadId });
  const presence = useQuery(api.shared.presence, { sessionToken: token, threadId }) ?? [];
  const assign = useMutation(api.shared.assign);
  const addNote = useMutation(api.shared.addNote);
  const removeNote = useMutation(api.shared.removeNote);
  const heartbeat = useMutation(api.shared.heartbeat);
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useLayoutEffect(() => setExpanded(new Set()), [threadId]);
  const openAtStart = useRef<{ threadId: string; first: string | null } | null>(null);
  if (t && openAtStart.current?.threadId !== t.id) openAtStart.current = { threadId: t.id, first: t.messages.find((m) => m.unread)?.id ?? null };

  // Presence: say we're here every 10 s while the window shows, and that we left.
  useEffect(() => {
    void heartbeat({ sessionToken: token, threadId, state: "viewing" }).catch(() => undefined);
    return () => void heartbeat({ sessionToken: token, threadId, state: "gone" }).catch(() => undefined);
  }, [heartbeat, threadId, token]);
  useVisibleInterval(() => void heartbeat({ sessionToken: token, threadId, state: "viewing" }).catch(() => undefined), 10_000);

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
        {presence.map((p) => (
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
            return <MessageCard key={m.id} m={m} onReply={() => onReply("reply")} loadKey={0} kind={t.kind} />;
          })}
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

/** Settings › Team: who's on each of my addresses, and invites waiting for me. */
export function TeamSettings() {
  const { token, attempt, say } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const mine = useQuery(api.shared.mine, { sessionToken: token });
  const respond = useMutation(api.shared.respond);
  const [open, setOpen] = useState<Id<"addresses"> | null>(null);
  return (
    <>
      {!!mine?.invites.length && (
        <section className="mb-6">
          <h2 className="m-0 mb-1 text-[13px] font-semibold">Invites for you</h2>
          {mine.invites.map((i) => (
            <div key={i.id} className="row-setting">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="mono font-medium">{i.address}</span>
                <span className="text-[12px] text-ink-soft">
                  {i.from} invited you as a {i.role}
                </span>
              </div>
              <Button className="s" variant="primary" onClick={() => void attempt(() => respond({ sessionToken: token, memberId: i.id, accept: true })).then(() => say(`Joined ${i.address}. It's under Team in the sidebar`))}>
                Join
              </Button>
              <Button className="s ghost" onClick={() => void attempt(() => respond({ sessionToken: token, memberId: i.id, accept: false }))}>
                Decline
              </Button>
            </div>
          ))}
        </section>
      )}
      <p className="m-0 mb-3 text-[12px] text-ink-soft">
        Invite other EchoMail users to one of your addresses. They see its mail, assign threads, leave notes and reply from it. Mail stays in your account and goes out through your Resend connection. Viewers can read and leave notes only.
      </p>
      {addresses.map((a) => (
        <div key={a.id} className="border-b border-line py-2">
          <button className="flex w-full items-center gap-3 border-0 bg-transparent py-2 text-left" onClick={() => setOpen(open === a.id ? null : a.id)}>
            <span className="mono flex-1 truncate">{a.address}</span>
            <span className="d3 text-[12px]">{mine?.inboxes.some((x) => x.addressId === a.id) ? "shared" : "just you"}</span>
            <span className="k">{open === a.id ? "−" : "+"}</span>
          </button>
          {open === a.id && <Members addressId={a.id} />}
        </div>
      ))}
      {!addresses.length && <p className="d3">Create an address under Domains first.</p>}
    </>
  );
}

function Members({ addressId }: { addressId: Id<"addresses"> }) {
  const { token, attempt, say } = useMail();
  const members = useQuery(api.shared.members, { sessionToken: token, addressId }) ?? [];
  const invite = useMutation(api.shared.invite);
  const setRole = useMutation(api.shared.setRole);
  const remove = useMutation(api.shared.removeMember);
  const [name, setName] = useState("");
  const [role, setNewRole] = useState<"member" | "viewer">("member");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2 pb-3">
      {members.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center gap-3 text-[12.5px]">
          <span className="av">{initials({ address: m.username })}</span>
          <span className="min-w-0 flex-1 truncate">
            {m.username} {m.status === "invited" && <span className="tg h">invited {ago(m.invitedAt)}</span>}
          </span>
          <div className="seg">
            {(["member", "viewer"] as const).map((r) => (
              <button key={r} aria-selected={m.role === r} onClick={() => void attempt(() => setRole({ sessionToken: token, memberId: m.id, role: r }))}>
                {r === "member" ? "Member" : "Viewer"}
              </button>
            ))}
          </div>
          <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, memberId: m.id })).then(() => say(`${m.username} removed`))}>
            Remove
          </Button>
        </div>
      ))}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await invite({ sessionToken: token, addressId, username: name, role });
            say(`Invited ${name}. They'll see it in Settings › Team`);
            setName("");
            setError(null);
          } catch (err) {
            setError(errorText(err));
          }
        }}
      >
        <span className="inp mono min-w-[160px] flex-1">
          <input placeholder="username" value={name} onChange={(e) => setName(e.target.value)} aria-label="Username to invite" />
        </span>
        <div className="seg">
          <button type="button" aria-selected={role === "member"} onClick={() => setNewRole("member")}>
            Member
          </button>
          <button type="button" aria-selected={role === "viewer"} onClick={() => setNewRole("viewer")}>
            Viewer
          </button>
        </div>
        <Button type="submit" disabled={!name.trim()}>
          Invite
        </Button>
      </form>
      <ErrorNote>{error}</ErrorNote>
      {!members.length && <span className="d3 text-[12px]">{plural(0, "person", "people")} invited yet.</span>}
      <span className="d3 text-[11.5px]">
        In the team view: <Kbd keys={["E"]} /> done <Kbd keys={["P"]} /> pending <Kbd keys={["I"]} /> take it
      </span>
    </div>
  );
}
