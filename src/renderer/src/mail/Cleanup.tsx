// Cleanup: who sends you the most, how much of it you read, and one key to stop it.
// Never deletes: "clear" marks mail done (Z undoes), "block" sends it to Spam (Z undoes).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { initials, longTime, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { useMail, type Kind } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { EmptyStage, NothingOpen } from "./Empty";
import { KindPicker } from "./Pickers";
import { NewSenderInbox } from "./SenderInbox";
import { Glyph } from "./ThreadList";

type Overview = NonNullable<FunctionReturnType<typeof api.cleanup.overview>>;
type SenderStat = Overview["senders"][number];
type How = "one-click" | "email" | "page";

const HOW_LABEL: Record<How, string> = { "one-click": "one click", email: "by email", page: "on their site" };
const HOW_NOTE: Record<How, string> = {
  "one-click": "Instant. Uses the sender's one-click link; nothing is sent from your address.",
  email: "Sends a short unsubscribe email from your address to the list.",
  page: "This sender only offers a web page, so it opens in your browser.",
};

/** Runs one unsubscribe and says what happened. `confirmEmail` skips the per-sender question (batch already asked). */
export function useUnsubscribe() {
  const { token, say } = useMail();
  const unsubscribe = useAction(api.mailActions.unsubscribe);
  return useCallback(
    async (messageId: Id<"messages">, opts: { confirmEmail?: boolean; quiet?: boolean } = {}): Promise<"done" | "opened" | "skipped" | "failed"> => {
      let r = await unsubscribe({ sessionToken: token, messageId, ...(opts.confirmEmail ? { confirmed: true } : {}) });
      if (r.ok && r.how === "confirm") {
        if (!window.confirm(`Send an unsubscribe email to ${r.to}?`)) return "skipped";
        r = await unsubscribe({ sessionToken: token, messageId, confirmed: true });
      }
      if (!r.ok) {
        if (!opts.quiet) say(r.error);
        return "failed";
      }
      if (r.how === "open") {
        window.echo.openExternal(r.url);
        if (!opts.quiet) say("Opened the sender's unsubscribe page in your browser");
        return "opened";
      }
      if (!opts.quiet) say(r.how === "one-click" ? "Unsubscribed" : "Unsubscribe request sent");
      return "done";
    },
    [say, token, unsubscribe],
  );
}

/** Unsubscribe with its method spelled out, so nobody wonders what clicking does. */
export function UnsubscribeButton({ target, data }: { target: { messageId: Id<"messages">; how: How } | null; data?: string }) {
  const run = useUnsubscribe();
  const [busy, setBusy] = useState(false);
  if (!target) return null;
  return (
    <Button
      className="s"
      keys={["U"]}
      busy={busy}
      data-unsubscribe-target={data}
      title={HOW_NOTE[target.how]}
      onClick={async () => {
        setBusy(true);
        await run(target.messageId);
        setBusy(false);
      }}
    >
      Unsubscribe <span className="d3 font-normal">· {HOW_LABEL[target.how]}</span>
    </Button>
  );
}

function Weeks({ weeks, tall = false }: { weeks: number[]; tall?: boolean }) {
  const max = Math.max(1, ...weeks);
  return (
    <span className={`weeks ${tall ? "tall" : ""}`} aria-label={`${weeks.reduce((a, b) => a + b, 0)} emails over ${weeks.length} weeks`}>
      {weeks.map((n, i) => (
        <i key={i} style={{ height: `${n ? Math.max(14, Math.round((n / max) * 100)) : 6}%` }} className={n ? "" : "z"} />
      ))}
    </span>
  );
}

function verdict(s: SenderStat): { text: string; act: "block" | "unsubscribe" | "feed" | null } {
  const rate = s.count ? s.read / s.count : 0;
  if (s.status === "block") return { text: "Blocked. Their mail goes straight to Spam.", act: null };
  if (s.ignoredUnsubscribe > 0)
    return { text: `You unsubscribed ${s.unsubscribedAt ? `on ${new Date(s.unsubscribedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "earlier"}, and ${plural(s.ignoredUnsubscribe, "email")} still came after. Blocking stops them for good.`, act: "block" };
  if (s.list && s.count >= 4 && rate < 0.2) return { text: `You opened ${Math.round(rate * 100)}% of these. Unsubscribing stops them at the source.`, act: s.unsubscribe ? "unsubscribe" : "block" };
  if (s.list && rate >= 0.5 && s.kind !== "newsletter") return { text: "You read most of these. Moving them to Newsletters keeps them out of the way without losing them.", act: "feed" };
  if (s.list && rate >= 0.5) return { text: "You read most of these, so they're earning their place.", act: null };
  if (!s.list && s.kind === "person") return { text: "A person, not a mailing list.", act: null };
  return { text: s.unsubscribedAt ? "Unsubscribed, and nothing has come since." : "Automated mail.", act: null };
}

function SenderRow({ s, on, picked, onClick }: { s: SenderStat; on: boolean; picked: boolean; onClick: () => void }) {
  const rate = s.count ? Math.round((s.read / s.count) * 100) : 0;
  return (
    <button id={`s-${s.address}`} role="option" aria-selected={on} className={`r sender ${on ? "sel" : ""} ${picked ? "picked" : ""}`} onClick={onClick}>
      {picked ? <i className="pick" aria-label="Selected" /> : <Glyph kind={s.kind} />}
      <div className="a">
        <span className="f">{s.name ?? s.address}</span>
        {s.ignoredUnsubscribe > 0 && <span className="tg h">ignored unsubscribe</span>}
        {s.status === "block" && <span className="tg h">blocked</span>}
        {s.unsubscribedAt && !s.ignoredUnsubscribe && <span className="tg">unsubscribed</span>}
        <span className="mono t font-semibold text-ink">{s.count}</span>
      </div>
      <div className="b flex items-center gap-2">
        <span className="mono d3 truncate">{s.address}</span>
        <span className="flex-1" />
        <span className="mono d3 whitespace-nowrap">{s.list ? `read ${rate}%` : `${s.read} read`}</span>
        <Weeks weeks={s.weeks} />
      </div>
    </button>
  );
}

type Sort = "most" | "unread";
type Who = "bulk" | "all";

export type CleanupActions = { onSearch: (q: string) => void; onOpenThread: (id: string) => void; onSenderInbox: (id: Id<"senderInboxes">) => void };

export function CleanupScreen({ actions }: { actions: CleanupActions }) {
  const { token, say, attempt, move, setKind } = useMail();
  const data = useQuery(api.cleanup.overview, { sessionToken: token });
  const clear = useMutation(api.cleanup.clear);
  const block = useMutation(api.cleanup.block);
  const unblock = useMutation(api.cleanup.unblock);
  const unsub = useUnsubscribe();
  const [sort, setSort] = useState<Sort>("most");
  const [who, setWho] = useState<Who>("bulk");
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [overlay, setOverlay] = useState<"kind" | "inbox" | null>(null);

  const rows = useMemo(() => {
    const all = (data?.senders ?? []).filter((s) => who === "all" || s.list || s.kind !== "person");
    if (sort === "unread") return [...all].filter((s) => s.count >= 3).sort((a, b) => a.read / a.count - b.read / b.count || b.count - a.count);
    return all;
  }, [data, sort, who]);
  const cur = Math.min(cursor, Math.max(0, rows.length - 1));
  const s = rows[cur];
  useEffect(() => setCursor(0), [sort, who]);
  useEffect(() => {
    if (s) document.getElementById(`s-${s.address}`)?.scrollIntoView({ block: "nearest" });
  }, [s]);
  const detail = useQuery(api.cleanup.sender, s ? { sessionToken: token, address: s.address } : "skip");

  const targets = (): SenderStat[] => (picked.size ? rows.filter((r) => picked.has(r.address)) : s ? [s] : []);

  const clearSenders = async () => {
    const list = targets().filter((x) => x.inInbox > 0);
    if (!list.length) return say("Nothing from them in the inbox");
    const ids: Id<"threads">[] = [];
    for (const x of list) {
      const got = await attempt(() => clear({ sessionToken: token, address: x.address }));
      if (got) ids.push(...got);
    }
    setPicked(new Set());
    say(`Cleared ${plural(ids.length, "thread")}${list.length > 1 ? ` from ${list.length} senders` : ""}`, () => void move(ids, "inbox", { label: "Back in the inbox" }));
  };

  const blockSenders = async () => {
    const list = targets().filter((x) => x.status !== "block");
    if (!list.length) return;
    const undo: { address: string; restore: { id: Id<"threads">; folder: string }[] }[] = [];
    for (const x of list) {
      const got = await attempt(() => block({ sessionToken: token, address: x.address }));
      if (got) undo.push({ address: x.address, restore: got });
    }
    setPicked(new Set());
    say(list.length === 1 ? `Blocked ${list[0].address}. Their mail goes to Spam` : `Blocked ${list.length} senders`, () =>
      void Promise.all(undo.map((u) => unblock({ sessionToken: token, ...u }))).then(() => say("Unblocked")),
    );
  };

  const unsubscribeSenders = async () => {
    const list = targets().filter((x) => x.unsubscribe);
    if (!list.length) return say(s?.status === "block" ? "Blocked already" : "This sender has no unsubscribe link. Block them instead (!)");
    if (list.length === 1) return void unsub(list[0].unsubscribe!.messageId);
    const byHow = (h: How) => list.filter((x) => x.unsubscribe!.how === h);
    const email = byHow("email");
    const page = byHow("page");
    const sendEmails = email.length > 0 && window.confirm(`${plural(email.length, "sender")} only take an unsubscribe email from your address. Send ${email.length === 1 ? "it" : "them"}?`);
    let done = 0;
    for (const x of [...byHow("one-click"), ...(sendEmails ? email : [])]) {
      say(`Unsubscribing ${done + 1} of ${list.length - page.length}…`);
      if ((await unsub(x.unsubscribe!.messageId, { confirmEmail: true, quiet: true })) === "done") done++;
    }
    setPicked(new Set());
    say(`Unsubscribed from ${plural(done, "sender")}${page.length ? ` · ${page.length} only have a web page: open each from its row` : ""}`);
  };

  const toggle = (address: string) => setPicked((p) => (p.has(address) ? new Set([...p].filter((x) => x !== address)) : new Set(p).add(address)));

  useKeys(
    {
      j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
      k: () => setCursor((c) => Math.max(0, c - 1)),
      ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
      ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
      x: () => s && toggle(s.address),
      u: () => void unsubscribeSenders(),
      e: () => void clearSenders(),
      "!": () => void blockSenders(),
      m: () => s && setOverlay("kind"),
      b: () => s && setOverlay("inbox"),
      Enter: () => s && actions.onSearch(`from:${s.address} in:all`),
      "1": () => setSort("most"),
      "2": () => setSort("unread"),
      w: () => setWho((w) => (w === "bulk" ? "all" : "bulk")),
      Escape: () => picked.size > 0 && setPicked(new Set()),
    },
    { enabled: overlay === null },
  );

  if (data === undefined) return <div className="pane" aria-busy />;
  if (data === null || data.senders.length === 0)
    return <EmptyStage shape="ring" title="Nothing to clean up" text="Senders show up here once mail arrives, ranked by how much they send and how much of it you read." />;

  const v = s ? verdict(s) : null;
  return (
    <div className="panes">
      <div className="pane list">
        <div className="ph">
          {picked.size ? (
            <>
              <span className="pt">{picked.size} selected</span>
              <span className="flex-1" />
              <Button className="s" keys={["U"]} onClick={() => void unsubscribeSenders()}>
                Unsubscribe
              </Button>
              <Button className="s" keys={["E"]} onClick={() => void clearSenders()}>
                Clear
              </Button>
              <Button className="s ghost" keys={["Esc"]} onClick={() => setPicked(new Set())}>
                Done
              </Button>
            </>
          ) : (
            <>
              <span className="pt">Cleanup</span>
              <span className="mono d3">{plural(rows.length, "sender")}</span>
              <span className="flex-1" />
              <div className="seg" role="tablist" aria-label="Sort">
                <button aria-selected={sort === "most"} onClick={() => setSort("most")}>
                  Most mail
                </button>
                <button aria-selected={sort === "unread"} onClick={() => setSort("unread")}>
                  Least read
                </button>
              </div>
            </>
          )}
        </div>
        <div className="flex flex-none items-center gap-2 border-b border-line px-4 py-2 text-[12px] text-ink-soft">
          <button className={`tg ${who === "bulk" ? "x" : ""}`} onClick={() => setWho("bulk")}>
            Lists and services
          </button>
          <button className={`tg ${who === "all" ? "x" : ""}`} onClick={() => setWho("all")}>
            Everyone
          </button>
          <span className="flex-1" />
          <span className="echo-hint mono d3">
            <Kbd keys={["X"]} /> select
          </span>
        </div>
        <div className="scroll pt-1.5" role="listbox" aria-label="Senders" aria-multiselectable>
          {rows.map((x, i) => (
            <SenderRow key={x.address} s={x} on={i === cur} picked={picked.has(x.address)} onClick={() => setCursor(i)} />
          ))}
          {!rows.length && <div className="p-6 d3">{sort === "unread" ? "Nobody sends enough to rank yet." : "No lists or services yet."}</div>}
        </div>
      </div>
      {s && v ? (
        <div className="pane">
          <div className="scroll">
            <div className="contact-page">
              <div className="flex items-center gap-4">
                <span className="av lg">{initials({ name: s.name ?? undefined, address: s.address })}</span>
                <div className="min-w-0 flex-1">
                  <h1 className="m-0 truncate text-[26px] leading-[32px] font-semibold tracking-[-0.03em]">{s.name ?? s.address}</h1>
                  <div className="mono d2 mt-0.5 truncate" data-selectable>
                    {s.address}
                  </div>
                </div>
              </div>
              <p className={`verdict ${v.act ? "act" : ""}`}>{v.text}</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {s.unsubscribe && <UnsubscribeButton target={s.unsubscribe} />}
                <Button className="s" keys={["E"]} disabled={!s.inInbox} onClick={() => void clearSenders()}>
                  Clear inbox{s.inInbox ? ` · ${s.inInbox}` : ""}
                </Button>
                {s.status !== "block" && (
                  <Button className="s" keys={["!"]} onClick={() => void blockSenders()}>
                    Block
                  </Button>
                )}
                <Button className="s ghost" keys={["M"]} onClick={() => setOverlay("kind")}>
                  Category
                </Button>
                <Button className="s ghost" keys={["B"]} onClick={() => setOverlay("inbox")}>
                  Own inbox
                </Button>
              </div>
              {s.unsubscribe && <p className="d3 m-0 mt-2 text-[12px]">{HOW_NOTE[s.unsubscribe.how as How]}</p>}

              <div className="contact-stats">
                <div>
                  <b>{s.count}</b>
                  <span>emails in {data.weeks} weeks</span>
                </div>
                <div>
                  <b>{s.read}</b>
                  <span>opened</span>
                </div>
                <div>
                  <b>{s.inInbox}</b>
                  <span>in the inbox</span>
                </div>
                <div>
                  <b>{shortTime(s.lastAt)}</b>
                  <span>last one</span>
                </div>
              </div>
              <div className="mt-5">
                <div className="mb-2 flex items-baseline gap-2 text-[12px]">
                  <span className="font-medium">Every week</span>
                  <span className="d3">oldest to newest</span>
                </div>
                <Weeks weeks={s.weeks} tall />
              </div>
              <div className="mt-6 mb-2 flex items-baseline gap-2 text-[12px]">
                <span className="font-medium">Recent</span>
                <span className="flex-1" />
                <button className="btn s ghost" onClick={() => actions.onSearch(`from:${s.address} in:all`)}>
                  All their mail <span className="k">↵</span>
                </button>
              </div>
              {detail?.recent.map((m) => (
                <button key={m.threadId} className="contact-mail" onClick={() => actions.onOpenThread(m.threadId)}>
                  <span className={`truncate ${m.unread ? "font-semibold" : ""}`}>{m.subject}</span>
                  <span className="d3 truncate">{m.unread ? "unread" : m.folder === "archive" ? "done" : m.folder}</span>
                  <span className="mono d3" title={longTime(m.date)}>
                    {shortTime(m.date)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <NothingOpen text="Pick a sender" />
      )}
      {overlay === "kind" && s && (
        <KindPicker
          current={s.kind as Kind}
          onClose={() => setOverlay(null)}
          onPick={(k, forSender) => void (detail?.threadIds.length ? setKind(detail.threadIds.slice(0, 500), k, forSender) : undefined)}
        />
      )}
      {overlay === "inbox" && s && <NewSenderInbox address={s.address} onClose={() => setOverlay(null)} onCreated={(id) => (setOverlay(null), actions.onSenderInbox(id))} />}
    </div>
  );
}
