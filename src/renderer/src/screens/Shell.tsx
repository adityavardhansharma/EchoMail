import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSession } from "../lib/session";
import { MailProvider, useMail, type Box, type ThreadRow } from "../lib/mail";
import { useKeys } from "../lib/keys";
import { plural, shortTime, who } from "../lib/format";
import { ConnectResend, type Grant } from "../ui/ConnectResend";
import { Button, Kbd, TitleBar } from "../ui/kit";
import { ThreadList } from "../mail/ThreadList";
import { ThreadView, useThread, lastMessageId, type ReplyMode } from "../mail/ThreadView";
import { Compose } from "../mail/Compose";
import { Domains } from "../mail/Domains";
import { KeyMap, Palette, type Command } from "../mail/Overlays";

type Route = { view: "mail"; box: Box; addressId?: Id<"addresses"> } | { view: "search" } | { view: "drafts" } | { view: "domains" };

const BOXES: { box: Box; label: string; keys: string[] }[] = [
  { box: "inbox", label: "Inbox", keys: ["G", "I"] },
  { box: "starred", label: "Starred", keys: ["G", "S"] },
  { box: "sent", label: "Sent", keys: ["G", "T"] },
  { box: "archive", label: "Done", keys: ["G", "A"] },
  { box: "trash", label: "Trash", keys: ["G", "#"] },
];
const BOX_LABEL: Record<Box, string> = { inbox: "Inbox", starred: "Starred", sent: "Sent", archive: "Done", trash: "Trash" };

export function Shell() {
  return (
    <MailProvider>
      <Window />
    </MailProvider>
  );
}

/** Words to highlight from a search query (operators excluded). */
function searchWords(q: string): string[] {
  return q
    .split(/\s+/)
    .filter((w) => w && !/^[a-z]+:/i.test(w))
    .map((w) => w.replace(/"/g, ""))
    .filter((w) => w.length > 1);
}

function Window() {
  const { state, signOut, persisted } = useSession();
  const mail = useMail();
  const { token, echo, say, move, star, setUnread, attempt } = mail;
  const me = state.status === "signedIn" ? state.me : undefined;

  const [route, setRoute] = useState<Route>({ view: "mail", box: "inbox" });
  const [cursor, setCursor] = useState(0);
  const [composeId, setComposeId] = useState<Id<"drafts"> | null>(null);
  const [overlay, setOverlay] = useState<"palette" | "keys" | "reconnect" | null>(null);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [loadImagesKey, setLoadImagesKey] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);

  const counts = useQuery(api.mail.counts, { sessionToken: token });
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const drafts = useQuery(api.drafts.list, route.view === "drafts" ? { sessionToken: token } : "skip");
  const startDraft = useMutation(api.drafts.start);
  const deleteForever = useMutation(api.mail.deleteForever);
  const reconnect = useAction(api.account.reconnectResend);

  const mailArgs = route.view === "mail" ? { sessionToken: token, box: route.box, ...(route.addressId ? { addressId: route.addressId } : {}) } : "skip";
  const list = usePaginatedQuery(api.mail.listThreads, mailArgs, { initialNumItems: 60 });

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 120);
    return () => clearTimeout(t);
  }, [query]);
  const searchStarted = useRef(0);
  const search = useQuery(api.mail.search, route.view === "search" && debounced ? { sessionToken: token, q: debounced } : "skip");
  const [searchMs, setSearchMs] = useState<number | null>(null);
  useEffect(() => {
    searchStarted.current = performance.now();
  }, [debounced]);
  useEffect(() => {
    if (search) setSearchMs(Math.round(performance.now() - searchStarted.current));
  }, [search]);

  const rows: (ThreadRow & { matchSnippet?: string })[] = useMemo(() => {
    if (route.view === "mail") return list.results;
    if (route.view === "search") return search?.results ?? [];
    return [];
  }, [route.view, list.results, search]);

  const cur = Math.min(cursor, Math.max(0, rows.length - 1));
  const openRow = rows[cur] ?? null;
  const openId = openRow?.id ?? null;
  const openThread = useThread(openId);
  const box: Box = route.view === "mail" ? route.box : "inbox";

  // Reset the cursor when the list changes identity.
  const listKey = route.view === "mail" ? `${route.box}:${route.addressId ?? ""}` : route.view;
  useEffect(() => setCursor(0), [listKey]);

  // ---------- notifications and badge ----------
  const latest = useQuery(api.mail.latestInbound, { sessionToken: token });
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!latest) return;
    if (!seen.current) {
      seen.current = new Set(latest.map((m) => m.id));
      return;
    }
    for (const m of [...latest].reverse()) {
      if (seen.current.has(m.id)) continue;
      seen.current.add(m.id);
      if (Date.now() - m.date < 15 * 60_000) window.echo.mail.notify({ title: who(m.from), body: m.subject || "(no subject)", threadId: m.threadId });
    }
  }, [latest]);
  useEffect(() => {
    if (counts) window.echo.mail.setBadge(counts.inbox);
  }, [counts]);
  useEffect(
    () =>
      window.echo.mail.onOpenThread((id) => {
        setComposeId(null);
        setRoute({ view: "mail", box: "inbox" });
        const i = list.results.findIndex((r) => r.id === id);
        if (i >= 0) setCursor(i);
      }),
    [list.results],
  );

  // ---------- actions ----------
  const go = useCallback((r: Route) => {
    setComposeId(null);
    setRoute(r);
    if (r.view === "search") requestAnimationFrame(() => searchInput.current?.focus());
  }, []);

  const compose = useCallback(
    async (mode: "new" | ReplyMode, messageId?: Id<"messages"> | null) => {
      if (mode !== "new" && !messageId) return;
      const id = await attempt(() => startDraft({ sessionToken: token, mode, messageId: messageId ?? undefined }));
      if (id) setComposeId(id);
    },
    [attempt, startDraft, token],
  );

  const ids = openId ? [openId] : [];
  const done = (mouse?: string) => {
    if (!openRow) return;
    if (openRow.folder === "inbox") void move(ids, "archive", { from: "inbox", mouse });
    else void move(ids, "inbox", { from: openRow.folder, label: "Moved to the inbox", mouse });
  };
  const trash = (mouse?: string) => openRow && openRow.folder !== "trash" && void move(ids, "trash", { from: openRow.folder, mouse });
  const toggleStar = (mouse?: string) => openRow && void star(ids, !openRow.starred, mouse);
  const markUnread = () => {
    if (!openRow) return;
    void setUnread(ids, true);
    say("Marked unread");
  };
  const purge = () =>
    openRow?.folder === "trash" &&
    void attempt(async () => {
      await deleteForever({ sessionToken: token, threadIds: ids });
      say("Deleted for good");
    });
  const last = lastMessageId(openThread);

  const step = (d: number) => setCursor((c) => Math.max(0, Math.min(rows.length - 1, c + d)));

  const commands: Command[] = [
    { group: "Write", label: "Compose", keys: ["C"], run: () => void compose("new") },
    { group: "Write", label: "Reply", keys: ["R"], run: () => void compose("reply", last), hidden: !last },
    { group: "Write", label: "Reply all", keys: ["A"], run: () => void compose("replyAll", last), hidden: !last },
    { group: "Write", label: "Forward", keys: ["F"], run: () => void compose("forward", last), hidden: !last },
    { group: "Thread", label: openRow?.folder === "inbox" ? "Done" : "Move to inbox", keys: ["E"], run: () => done(), hidden: !openRow },
    { group: "Thread", label: "Move to trash", keys: ["#"], run: () => trash(), hidden: !openRow || openRow.folder === "trash" },
    { group: "Thread", label: "Delete for good", run: purge, hidden: openRow?.folder !== "trash" },
    { group: "Thread", label: openRow?.starred ? "Unstar" : "Star", keys: ["S"], run: () => toggleStar(), hidden: !openRow },
    { group: "Thread", label: "Mark unread", keys: ["U"], run: markUnread, hidden: !openRow },
    { group: "Thread", label: "Load images", keys: ["I"], run: () => setLoadImagesKey((k) => k + 1), hidden: !openRow },
    ...BOXES.map((b) => ({ group: "Go to", label: b.label, keys: b.keys, run: () => go({ view: "mail", box: b.box }) })),
    { group: "Go to", label: "Drafts", keys: ["G", "D"], run: () => go({ view: "drafts" }) },
    { group: "Go to", label: "Domains", run: () => go({ view: "domains" }) },
    ...addresses.map((a) => ({ group: "Inbox", label: a.address, run: () => go({ view: "mail", box: "inbox", addressId: a.id }) })),
    { group: "Search", label: "Search mail", keys: ["/"], run: () => go({ view: "search" }) },
    { group: "Help", label: "Keyboard shortcuts", keys: ["?"], run: () => setOverlay("keys") },
    { group: "Account", label: "Reconnect Resend", run: () => setOverlay("reconnect") },
    { group: "Account", label: "Sign out", keys: ["Ctrl", "Q"], run: () => void signOut() },
    { group: "Account", label: "Sign out everywhere", run: () => void signOut(true) },
  ];

  const listView = route.view === "mail" || route.view === "search";
  useKeys(
    {
      "mod+k": () => setOverlay("palette"),
      "mod+q": () => void signOut(),
      "?": () => setOverlay("keys"),
      c: () => void compose("new"),
      "/": () => go({ view: "search" }),
      "g i": () => go({ view: "mail", box: "inbox" }),
      "g s": () => go({ view: "mail", box: "starred" }),
      "g t": () => go({ view: "mail", box: "sent" }),
      "g a": () => go({ view: "mail", box: "archive" }),
      "g #": () => go({ view: "mail", box: "trash" }),
      "g d": () => go({ view: "drafts" }),
      z: () => echo?.undo?.(),
      ...(listView
        ? {
            j: () => step(1),
            k: () => step(-1),
            ArrowDown: () => step(1),
            ArrowUp: () => step(-1),
            o: () => undefined,
            Enter: () => undefined,
            e: () => done(),
            "#": () => trash(),
            s: () => toggleStar(),
            u: markUnread,
            i: () => setLoadImagesKey((k) => k + 1),
            r: () => void compose("reply", last),
            a: () => void compose("replyAll", last),
            f: () => void compose("forward", last),
            Escape: () => route.view === "search" && go({ view: "mail", box: "inbox" }),
          }
        : { Escape: () => route.view !== "domains" && go({ view: "mail", box: "inbox" }) }),
    },
    { enabled: !composeId && overlay === null },
  );
  useKeys({ Escape: () => setOverlay(null) }, { enabled: overlay !== null && overlay !== "palette", inFields: ["Escape"] });

  const onReconnect = useCallback(
    async (grant: Grant) => {
      const r = await reconnect({ sessionToken: token, grant });
      if (!r.ok) return r.error;
      setOverlay(null);
      say("Resend reconnected. Nothing was lost.");
      return null;
    },
    [reconnect, say, token],
  );

  // ---------- layout ----------
  const needsReconnect = me?.resend?.status === "reconnect";
  const crumb =
    route.view === "mail"
      ? `/ ${BOX_LABEL[route.box].toLowerCase()} / ${route.addressId ? (addresses.find((a) => a.id === route.addressId)?.address ?? "") : "all"}`
      : `/ ${route.view}`;
  const threadActions = openRow && (
    <>
      <Button className="s" keys={["E"]} onClick={() => done("E")}>
        {openRow.folder === "inbox" ? "Done" : "Move to inbox"}
      </Button>
      {openRow.folder !== "trash" ? (
        <Button className="s" keys={["#"]} onClick={() => trash("#")}>
          Trash
        </Button>
      ) : (
        <Button className="s" onClick={purge}>
          Delete for good
        </Button>
      )}
      <Button className="s" keys={["S"]} onClick={() => toggleStar("S")}>
        {openRow.starred ? "Unstar" : "Star"}
      </Button>
    </>
  );

  const rightPane = composeId ? (
    <Compose
      key={composeId}
      draftId={composeId}
      onClose={() => setComposeId(null)}
      onSent={(threadId) => {
        setComposeId(null);
        const i = rows.findIndex((r) => r.id === threadId);
        if (i >= 0) setCursor(i);
      }}
    />
  ) : openId ? (
    <ThreadView threadId={openId} position={`${cur + 1} / ${rows.length}${route.view === "mail" && !list.isLoading && list.status !== "Exhausted" ? "+" : ""}`} onReply={(m, id) => void compose(m, id)} actions={threadActions} loadImagesKey={loadImagesKey} />
  ) : (
    <div className="pane empty d3">{route.view === "search" ? "Pick a result to read it." : "Nothing selected."}</div>
  );

  const noAddresses = addresses.length === 0;
  const inboxZero = route.view === "mail" && route.box === "inbox" && !route.addressId && list.status !== "LoadingFirstPage" && rows.length === 0;

  let body: React.ReactNode;
  if (route.view === "domains") body = <Domains />;
  else if (inboxZero && !composeId)
    body = (
      <div className="pane relative grid place-items-center">
        <div className="rings pointer-events-none absolute inset-0" aria-hidden />
        <div className="relative flex flex-col items-center gap-2.5 text-center">
          <span className="mark mb-3.5" style={{ width: 64, height: 64, borderWidth: 3, background: "radial-gradient(circle, var(--ink) 0 10px, transparent 11px)" }} />
          {noAddresses ? (
            <>
              <h1 className="m-0 text-[44px] leading-[46px] font-semibold tracking-[-0.04em]">Nothing here yet</h1>
              <p className="m-0 max-w-[380px] text-[13.5px] leading-[21px] text-ink-soft">Add a domain and create an address. Mail sent to it lands here.</p>
              <div className="mt-4">
                <Button variant="primary" onClick={() => go({ view: "domains" })}>
                  Set up a domain
                </Button>
              </div>
            </>
          ) : (
            <>
              <h1 className="m-0 text-[64px] leading-[60px] font-semibold tracking-[-0.04em]">Nothing left</h1>
              <p className="m-0 text-[14px] text-ink-soft">Every thread is done. New mail shows up here live.</p>
              <div className="mt-5 flex gap-2.5">
                <Button keys={["G", "S"]} onClick={() => go({ view: "mail", box: "starred" })}>
                  Starred
                </Button>
                <Button keys={["C"]} onClick={() => void compose("new")}>
                  Compose
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  else if (route.view === "drafts")
    body = (
      <div className="panes">
        <div className="pane list">
          <div className="ph">
            <span className="pt">Drafts</span>
            <span className="mono d3">{drafts ? plural(drafts.length, "draft") : ""}</span>
          </div>
          <div className="scroll pt-1.5">
            {(drafts ?? []).map((d) => (
              <button key={d.id} className={`r ${d.id === composeId ? "sel cur" : ""}`} onClick={() => setComposeId(d.id)}>
                <i className="g person" style={{ border: "1px dashed var(--ink-faint)", background: "none" }} aria-hidden />
                <div className="a">
                  <span className="f">{d.to || "(no recipients)"}</span>
                  {d.error && <span className="tg h">not sent</span>}
                  <span className="mono d3 t">{shortTime(d.updatedAt)}</span>
                </div>
                <div className="b">
                  <b>{d.subject || "(no subject)"}</b> <span>— {d.snippet}</span>
                </div>
              </button>
            ))}
            {drafts?.length === 0 && <div className="p-6 d3">No drafts. Press C to write one.</div>}
          </div>
        </div>
        {composeId ? rightPane : <div className="pane empty d3">Pick a draft to keep writing.</div>}
      </div>
    );
  else
    body = (
      <div className="panes">
        <div className="pane list">
          {route.view === "search" ? (
            <div className="ph h-[56px]">
              <span className="mono d3 text-[15px]">/</span>
              <input
                ref={searchInput}
                className="min-w-0 flex-1 border-0 bg-transparent text-[16px] font-semibold text-ink outline-none"
                value={query}
                placeholder="from:maya has:attachment launch"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") (e.preventDefault(), query ? setQuery("") : go({ view: "mail", box: "inbox" }));
                  else if (e.key === "ArrowDown" || e.key === "Enter") (e.preventDefault(), (e.target as HTMLInputElement).blur(), setCursor(0));
                }}
                aria-label="Search"
              />
              {search && <span className="mono d3">{`${search.results.length}${search.results.length >= 60 ? "+" : ""} · ${searchMs ?? 0} ms`}</span>}
            </div>
          ) : (
            <div className="ph">
              <span className="pt">{route.addressId ? (addresses.find((a) => a.id === route.addressId)?.address ?? "Inbox") : BOX_LABEL[box]}</span>
              {box === "inbox" && counts && <span className="mono d3">{route.addressId ? (counts.byAddress[route.addressId] ?? 0) : counts.inbox} unread</span>}
              {box === "trash" && <span className="mono d3">emptied after 30 days</span>}
            </div>
          )}
          {route.view === "search" && search?.errors.length ? <div className="note mx-3 mt-3">{search.errors[0]}</div> : null}
          {route.view === "search" && !debounced ? (
            <div className="flex flex-col gap-1.5 p-5 text-[12.5px] text-ink-soft">
              <span className="d3 mb-1">Operators</span>
              <span className="mono">from: to: subject: alias:</span>
              <span className="mono">has:attachment is:unread is:starred</span>
              <span className="mono">in:inbox in:done in:sent in:trash</span>
              <span className="mono">before:2026-11-01 after:30d</span>
            </div>
          ) : (
            <ThreadList
              rows={rows}
              cursor={cur}
              openId={composeId ? null : openId}
              highlight={route.view === "search" ? searchWords(debounced) : []}
              onPick={(i) => {
                setComposeId(null);
                setCursor(i);
              }}
              onEndReached={route.view === "mail" && list.status === "CanLoadMore" ? () => list.loadMore(100) : undefined}
              footer={
                route.view === "search" && search && search.results.length === 0 ? (
                  <div className="p-6 d3">No mail matches. Try fewer words or another operator.</div>
                ) : rows.length === 0 && list.status !== "LoadingFirstPage" ? (
                  <div className="p-6 d3">Nothing in {BOX_LABEL[box].toLowerCase()}.</div>
                ) : null
              }
            />
          )}
        </div>
        {rightPane}
      </div>
    );

  const mode = composeId ? "Write" : route.view === "search" ? "Search" : route.view === "domains" ? "Domains" : route.view === "drafts" ? "Drafts" : BOX_LABEL[box];
  const hints: [string[], string][] = composeId
    ? [[["Ctrl", "↵"], "send"], [["Ctrl", "U"], "attach"], [["Esc"], "keep as draft"]]
    : route.view === "domains"
      ? [[["N"], "add"], [["V"], "check now"], [["1"], "copy a record"]]
      : listView
        ? [[["E"], openRow?.folder === "inbox" ? "done" : "to inbox"], [["R"], "reply"], [["#"], "trash"], [["/"], "search"], [["Ctrl", "K"], "commands"]]
        : [[["C"], "compose"], [["Ctrl", "K"], "commands"]];

  return (
    <div className="app relative">
      <TitleBar crumb={crumb} />
      <div className="flex min-h-0 pr-2">
        <nav className="side" aria-label="Mailboxes">
          <div className="mb-2 flex h-8 flex-none items-center gap-2 px-1.5 font-semibold">
            <span className="av">{me?.username.slice(0, 2) ?? "··"}</span>
            <span className="truncate">{me?.username ?? "…"}</span>
          </div>
          <Button variant="primary" block keys={["C"]} onClick={() => void compose("new")}>
            Compose
          </Button>
          <div className="h-2 flex-none" />
          {BOXES.map((b) => {
            const on = route.view === "mail" && route.box === b.box && !route.addressId;
            return (
              <button key={b.box} className={on ? "si on" : "si"} aria-current={on ? "page" : undefined} onClick={() => go({ view: "mail", box: b.box })}>
                {b.label}
                {b.box === "inbox" && !!counts?.inbox && <span className="n">{counts.inbox}</span>}
              </button>
            );
          })}
          <button className={route.view === "drafts" ? "si on" : "si"} onClick={() => go({ view: "drafts" })}>
            Drafts
            {!!counts?.drafts && <span className="n">{counts.drafts}</span>}
          </button>
          <button className={route.view === "search" ? "si on" : "si"} onClick={() => go({ view: "search" })}>
            Search <span className="n">/</span>
          </button>
          {addresses.length > 0 && <div className="side-label">Inboxes</div>}
          {addresses.map((a) => {
            const on = route.view === "mail" && route.addressId === a.id;
            const n = counts?.byAddress[a.id] ?? 0;
            return (
              <button key={a.id} className={`si ad ${on ? "on" : ""}`} title={a.address} onClick={() => go({ view: "mail", box: "inbox", addressId: a.id })}>
                <span className="trunc">{a.address}</span>
                {n > 0 && <span className="n">{n}</span>}
              </button>
            );
          })}
          <div className="side-label">Setup</div>
          <button className={route.view === "domains" ? "si on" : "si"} onClick={() => go({ view: "domains" })}>
            Domains
          </button>
          <span className="flex-1" />
          <div className="mt-2 flex flex-none flex-col gap-1 border-t border-line pt-2">
            <button className="si" onClick={() => (needsReconnect ? setOverlay("reconnect") : undefined)}>
              Resend
              <span className="n">{needsReconnect ? "reconnect" : me?.resend?.kind === "apiKey" ? "API key" : "connected"}</span>
            </button>
            <button className="si" onClick={() => void signOut()}>
              Sign out
              <span className="n inline-flex gap-1">
                <Kbd keys={["Ctrl", "Q"]} />
              </span>
            </button>
          </div>
        </nav>
        <main className="sheet relative flex min-w-0 flex-1 flex-col">
          {needsReconnect && (
            <div className="flex flex-none items-center gap-3 border-b border-line bg-raised px-4 py-3">
              <span className="h-2 w-2 rotate-45 bg-ink" aria-hidden />
              <div className="flex-1 text-[13px]">
                <b className="font-semibold">Resend access was removed.</b> <span className="text-ink-soft">Your mail is safe here. Reconnect to keep sending and receiving.</span>
              </div>
              <Button variant="primary" onClick={() => setOverlay("reconnect")}>
                Reconnect Resend
              </Button>
            </div>
          )}
          {!persisted && (
            <div className="flex-none border-b border-dashed border-edge px-4 py-2.5 text-[12.5px] text-ink-soft">
              This computer has no keychain available, so you'll be asked to sign in again next time.
            </div>
          )}
          {body}
        </main>
      </div>
      <footer className="echo" role="status" aria-live="polite">
        <span className="echo-mode">{mode}</span>
        {echo ? (
          <span className="echo-say" key={echo.at}>
            {echo.text}
            {echo.undo && (
              <span className="d3">
                {" · "}
                <span className="k">Z</span> undo
              </span>
            )}
          </span>
        ) : (
          listView &&
          rows.length > 0 && (
            <span>
              thread {cur + 1} of {rows.length}
            </span>
          )
        )}
        <span className="flex-1" />
        {hints.map(([keys, label]) => (
          <span key={label} className="echo-hint">
            <Kbd keys={keys} />
            {label}
          </span>
        ))}
        <span className="echo-hint" title={me ? `Signed in as ${me.username}` : undefined}>
          <span className="h-1.5 w-1.5 rounded-full bg-ink shadow-[0_0_0_3px_var(--line)]" />
          LIVE
        </span>
      </footer>
      {overlay === "palette" && <Palette commands={commands} onClose={() => setOverlay(null)} />}
      {overlay === "keys" && <KeyMap onClose={() => setOverlay(null)} />}
      {overlay === "reconnect" && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setOverlay(null)}>
          <div className="dialog flex flex-col gap-4" role="dialog" aria-label="Reconnect Resend">
            <div className="flex items-center gap-3">
              <span className="mark" />
              <b className="flex-1 font-semibold">Reconnect Resend</b>
              <span className="k">Esc</span>
            </div>
            <p className="m-0 text-[13px] leading-[20px] text-ink-soft">Use the same Resend account as before. If it's a different one, mail delivery is set up there instead.</p>
            <ConnectResend onGrant={onReconnect} cta="Reconnect with Resend" />
          </div>
        </div>
      )}
    </div>
  );
}
