import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { SyncProvider, threadStore, useThreadList } from "../lib/syncStore";
import { useSearch } from "../lib/search";
import { bootMark } from "../lib/boot";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSession } from "../lib/session";
import { lazyScreen, MailProvider, useEcho, useMail, type Box, type Folder, type ThreadRow } from "../lib/mail";
import { useHistoryAnnouncements } from "../mail/ResendHistory";
import { useKeys, useVisibleInterval } from "../lib/keys";
import { offlineBodies, useCached, useOffline, useOfflineStatus } from "../lib/offline";
import { plural, shortTime, who } from "../lib/format";
import { ConnectResend, type Grant } from "../ui/ConnectResend";
import { Button, Kbd, TitleBar } from "../ui/kit";
import { AccountMenu } from "../mail/AccountMenu";
import { EmptyStage, NothingOpen, type StageShape } from "../mail/Empty";
import { ThreadList } from "../mail/ThreadList";
import { ThreadView, lastMessageId, type ReplyMode } from "../mail/ThreadView";
import { ThreadPrefetch, clearBodyCache, useThread } from "../lib/threadData";
import { clearPreparedCache } from "../lib/sanitize";
import { Compose } from "../mail/Compose";
import { KeyMap, Palette, type Command } from "../mail/Overlays";
import { KindPicker, LabelPicker, WhenPicker } from "../mail/Pickers";
import { FeedView, groupSections, ModeTabs, SectionsList, specsFor, VIEW_LABEL, type Section, type ViewMode } from "../mail/Views";
import { Screener } from "../mail/Screener";
import { NewSenderInbox, SenderInboxHeader } from "../mail/SenderInbox";
import type { RuleDraft, SectionName } from "../mail/Settings";
import { MergePicker } from "../mail/ThreadTools";
import { bundleRows, BundlePane, UnsubscribeButton, type ListRow } from "../mail/Bundles";

// Screens off the everyday path load on first use (and in idle time shortly after start), so the window opens on less code.
const SettingsScreen = lazyScreen(() => import("../mail/Settings").then((m) => m.SettingsScreen));
const Domains = lazyScreen(() => import("../mail/Domains").then((m) => m.Domains));
const FilesScreen = lazyScreen(() => import("../mail/Files").then((m) => m.FilesScreen));
const AliasesScreen = lazyScreen(() => import("../mail/Aliases").then((m) => m.AliasesScreen));
const NewAliasSheet = lazyScreen(() => import("../mail/Aliases").then((m) => m.NewAliasSheet));
const SharedInboxScreen = lazyScreen(() => import("../mail/Team").then((m) => m.SharedInboxScreen));
const ListsScreen = lazyScreen(() => import("../mail/Lists").then((m) => m.ListsScreen));
const BroadcastsScreen = lazyScreen(() => import("../mail/Broadcasts").then((m) => m.BroadcastsScreen));
const ContactsScreen = lazyScreen(() => import("../mail/Contacts").then((m) => m.ContactsScreen));
const CleanupScreen = lazyScreen(() => import("../mail/Cleanup").then((m) => m.CleanupScreen));
const Onboarding = lazyScreen(() => import("../mail/Onboarding").then((m) => m.Onboarding));
const PrintSheet = lazyScreen(() => import("../mail/PrintSheet").then((m) => m.PrintSheet));
const LAZY = [SettingsScreen, Domains, FilesScreen, AliasesScreen, SharedInboxScreen, ListsScreen, BroadcastsScreen, ContactsScreen, CleanupScreen, PrintSheet];
/** After a "g" the next key may open one of these. */
const CHORD_SCREENS = [BroadcastsScreen, FilesScreen, ContactsScreen, CleanupScreen];

const SHARED_HINTS: [string[], string][] = [
  [["E"], "done"],
  [["P"], "pending"],
  [["I"], "take it"],
  [["R"], "reply"],
  [["Tab"], "next view"],
];

// Stable stand-ins while a query loads, so memoized values that depend on them don't recompute every render.
const NONE: never[] = [];

type Route =
  | { view: "mail"; box: Box; addressId?: Id<"addresses"> }
  | { view: "sender"; id: Id<"senderInboxes"> }
  | { view: "search" }
  | { view: "drafts" }
  | { view: "domains" }
  | { view: "files" }
  | { view: "aliases" }
  | { view: "settings" }
  | { view: "shared"; addressId: Id<"addresses"> }
  | { view: "lists" }
  | { view: "broadcasts" }
  | { view: "contacts" }
  | { view: "cleanup" }
  | { view: "thread"; id: Id<"threads">; back?: "broadcasts" | "contacts" | "cleanup" | "files" };

type Overlay = "palette" | "keys" | "reconnect" | "snooze" | "kind" | "label" | "sender" | "split" | "alias" | "print" | "merge" | null;

const BOXES: { box: Box; label: string; keys: string[] }[] = [
  { box: "inbox", label: "Inbox", keys: ["G", "I"] },
  { box: "later", label: "Reply later", keys: ["G", "L"] },
  { box: "aside", label: "Set aside", keys: ["G", "X"] },
  { box: "snoozed", label: "Snoozed", keys: ["G", "Z"] },
  { box: "screener", label: "Screener", keys: ["G", "R"] },
  { box: "starred", label: "Pinned", keys: ["G", "S"] },
];
const MORE: { box: Box; label: string; keys: string[] }[] = [
  { box: "sent", label: "Sent", keys: ["G", "T"] },
  { box: "archive", label: "Done", keys: ["G", "A"] },
  { box: "spam", label: "Spam", keys: ["G", "!"] },
  { box: "trash", label: "Trash", keys: ["G", "#"] },
];
const BOX_LABEL: Record<Box, string> = {
  inbox: "Inbox",
  later: "Reply later",
  aside: "Set aside",
  snoozed: "Snoozed",
  screener: "Screener",
  starred: "Pinned",
  sent: "Sent",
  archive: "Done",
  spam: "Spam",
  trash: "Trash",
};
const BOX_NOTE: Partial<Record<Box, string>> = {
  later: "answer these in one pass · replying clears them",
  aside: "kept for reference",
  snoozed: "they come back on their own",
  trash: "emptied after 30 days",
  spam: "images stay off here",
};

/** What an empty folder says, in the shape language: dashed = waiting, square = records, diamond = spam. */
const EMPTY: Partial<Record<Box, { shape: StageShape; title: string; text: string; keys?: [string[], string][] }>> = {
  later: { shape: "dashed-circle", title: "Nothing waiting on you", text: "Press L on a thread to set it aside for a reply. Answer them in one pass; replying clears them.", keys: [[["G", "I"], "back to inbox"]] },
  snoozed: { shape: "moon", title: "Nothing snoozed", text: "Snoozed threads leave the inbox and come back on their own at the time you pick.", keys: [[["H"], "snooze a thread"]] },
  sent: { shape: "arrow", title: "Nothing sent yet", text: "Mail you send from any of your addresses shows up here.", keys: [[["C"], "compose"]] },
  aside: { shape: "square", title: "Nothing set aside", text: "Keep things you'll need again, like tickets or confirmations, out of the inbox without marking them done.", keys: [[["A"], "set aside"]] },
  starred: { shape: "circle", title: "Nothing pinned", text: "Pinned threads stay at hand here until you unpin them.", keys: [[["S"], "pin a thread"]] },
  archive: { shape: "ring", title: "Nothing done yet", text: "Threads you mark done land here, searchable forever.", keys: [[["E"], "mark done"]] },
  spam: { shape: "diamond", title: "No spam", text: "Suspicious mail lands here with its images off. Nothing to look at right now." },
  trash: { shape: "dashed-square", title: "Trash is empty", text: "Deleted mail waits here for 30 days, then it's gone for good." },
};

/** A notification "thread" that opens Settings › Usage and limits instead of mail. */
const USAGE_LINK = "settings:usage";

export function Shell() {
  return (
    <MailProvider>
      <Synced>
        <Window />
      </Synced>
    </MailProvider>
  );
}

/** The thread store for this signed-in session (lib/syncStore). */
function Synced({ children }: { children: ReactNode }) {
  bootMark("shellRender");
  const { token } = useMail();
  return <SyncProvider token={token}>{children}</SyncProvider>;
}

function searchWords(q: string): string[] {
  return q
    .split(/\s+/)
    .filter((w) => w && !/^[a-z]+:/i.test(w))
    .map((w) => w.replace(/"/g, ""))
    .filter((w) => w.length > 1);
}

const readFolded = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem("echomail.folded") ?? "[]") as string[]);
  } catch {
    return new Set();
  }
};

function Window() {
  const { state, signOut, persisted } = useSession();
  const mail = useMail();
  const { token, say, move, star, setUnread, attempt, snooze, setKind, labels, spam, setCoach, undoLast } = mail;
  const me = state.status === "signedIn" ? state.me : undefined;

  const [route, setRoute] = useState<Route>({ view: "mail", box: "inbox" });
  const [cursor, setCursor] = useState(0);
  const [composeId, setComposeId] = useState<Id<"drafts"> | null>(null);
  // Drafts open in their own windows (pop-out compose).
  const [windowDrafts, setWindowDrafts] = useState<Set<string>>(new Set());
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [focus, setFocus] = useState(false);
  const [focusDone, setFocusDone] = useState(0);
  // The search box owns what's typed (so typing doesn't re-render this whole window); here is only the settled query.
  const query = useRef("");
  const [querySeed, setQuerySeed] = useState({ q: "", n: 0 });
  const [hasQuery, setHasQuery] = useState(false);
  const [debounced, setDebounced] = useState("");
  const [loadImagesKey, setLoadImagesKey] = useState(0);
  const [renameKey, setRenameKey] = useState(0);
  // A thread to keep the cursor on once the list catches up (after a merge moves it, or a split creates it).
  const [follow, setFollow] = useState<string | null>(null);
  const [specIndex, setSpecIndex] = useState(0);
  const [folded, setFolded] = useState<Set<string>>(readFolded);
  const [openBundles, setOpenBundles] = useState<Set<string>>(new Set());
  const [moreFolded, setMoreFolded] = useState(() => {
    try {
      return localStorage.getItem("echomail.more") !== "open";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("echomail.more", moreFolded ? "folded" : "open");
    } catch {
      /* per-viewer convenience only */
    }
  }, [moreFolded]);
  const [settingsAt, setSettingsAt] = useState<{ section?: SectionName; rule?: Partial<RuleDraft> | null }>({});
  const [splitDraft, setSplitDraft] = useState({ name: "", query: "" });
  const searchInput = useRef<HTMLInputElement>(null);

  const offline = useOffline();
  const [sleeping, setSleeping] = useState(false);
  useEffect(() => {
    return window.echo?.onSleep?.((s) => {
      setSleeping(s);
      if (s) {
        clearBodyCache();
        clearPreparedCache();
      }
    });
  }, []);
  const username = useCached("username", me?.username);
  const convex = useConvex();
  const settings = useCached("settings", useQuery(api.settings.get, { sessionToken: token }));
  const updateSettings = useMutation(api.settings.update);
  const counts = useCached("counts", useQuery(api.mail.counts, { sessionToken: token }));
  const addressList = useCached("addresses", useQuery(api.domains.addresses, { sessionToken: token }));
  const addresses = addressList ?? NONE;
  const senderInboxes = useQuery(api.senderInboxes.list, { sessionToken: token }) ?? NONE;
  const splits = useQuery(api.splits.list, { sessionToken: token }) ?? NONE;
  const aliasesOn = useQuery(api.aliases.onCount, { sessionToken: token });
  const team = useQuery(api.shared.mine, { sessionToken: token });
  const heartbeat = useMutation(api.shared.heartbeat);
  const [replyThread, setReplyThread] = useState<Id<"threads"> | null>(null);
  const drafts = useQuery(api.drafts.list, route.view === "drafts" ? { sessionToken: token } : "skip");
  const startDraft = useMutation(api.drafts.start);
  const cancelSend = useMutation(api.drafts.cancelSend);
  const deleteForever = useMutation(api.mail.deleteForever);
  const reorderSenders = useMutation(api.senderInboxes.reorder);
  const createSplit = useMutation(api.splits.create);
  const removeSplit = useMutation(api.splits.remove);
  const reconnect = useAction(api.account.reconnectResend);

  useEffect(() => {
    if (settings) setCoach(settings.coach);
  }, [settings, setCoach]);
  useEffect(() => {
    try {
      localStorage.setItem("echomail.folded", JSON.stringify([...folded]));
    } catch {
      /* per-viewer convenience only */
    }
  }, [folded]);

  // ---------- which list is showing ----------
  const address = route.view === "mail" && route.addressId ? addresses.find((a) => a.id === route.addressId) : undefined;
  // The inbox layout decides the first list query (its kinds and page size). Remembered on this device so the first
  // subscription is already the right one, instead of waiting for settings and then subscribing again.
  const [savedMode] = useState(() => {
    try {
      return localStorage.getItem("echomail.viewMode") as ViewMode | null;
    } catch {
      return null;
    }
  });
  const settingsMode = settings ? ((settings.viewMode as ViewMode | undefined) ?? "classic") : savedMode;
  useEffect(() => {
    try {
      if (settings) localStorage.setItem("echomail.viewMode", (settings.viewMode as string | undefined) ?? "classic");
    } catch {
      /* per-device convenience only */
    }
  }, [settings]);
  const viewMode: ViewMode = route.view === "mail" && route.box === "inbox" ? ((address?.viewMode as ViewMode | null) ?? settingsMode ?? "classic") : "classic";
  const specs = useMemo(() => specsFor(viewMode, splits), [viewMode, splits]);
  const spec = specs[Math.min(specIndex, specs.length - 1)];
  const isScreener = route.view === "mail" && route.box === "screener";

  const mailArgs =
    route.view === "mail" && !isScreener && !spec.query
      ? { sessionToken: token, box: route.box, ...(route.addressId ? { addressId: route.addressId } : {}), ...(spec.kinds ? { kinds: spec.kinds } : {}) }
      : "skip";
  // From the thread store (delta sync), not a subscription per list: switching folders, tabs or addresses is a
  // local filter, and new mail updates it without re-sending the list.
  const list = useThreadList(mailArgs === "skip" ? "skip" : { box: mailArgs.box, addressId: mailArgs.addressId, kinds: mailArgs.kinds });
  // The store is itself kept on disk, so lists show offline (and at start) without a second copy per list.
  const listRows = list.results;
  if (list.status !== "LoadingFirstPage") bootMark("firstList");
  const senderRows = useQuery(api.senderInboxes.threads, route.view === "sender" ? { sessionToken: token, id: route.id } : "skip");

  const searchQ = route.view === "search" ? debounced : spec.query ? `${spec.query} in:inbox` : "";
  const found = useSearch(token, searchQ);
  const searchLive = found.local ? undefined : found.value;
  // While the next query loads, the last results stay up (same search screen or split), rather than a blank list.
  const searchCtx = route.view === "search" ? "search" : `split:${spec.key}`;
  const lastSearch = useRef<{ ctx: string; value: NonNullable<typeof searchLive> } | null>(null);
  useEffect(() => {
    if (searchLive) lastSearch.current = { ctx: searchCtx, value: searchLive };
  }, [searchLive, searchCtx]);
  const search = searchLive ?? found.value ?? (searchQ && lastSearch.current?.ctx === searchCtx ? lastSearch.current.value : undefined);
  const searchStarted = useRef(0);
  const [searchMs, setSearchMs] = useState<number | null>(null);
  useEffect(() => {
    searchStarted.current = performance.now();
  }, [searchQ]);
  useEffect(() => {
    if (searchLive) setSearchMs(Math.round(performance.now() - searchStarted.current));
  }, [searchLive]);
  const highlight = useMemo(() => (route.view === "search" ? searchWords(debounced) : NONE), [route.view, debounced]);

  const sections: Section[] = useMemo(() => (viewMode === "sections" ? groupSections(listRows) : []), [viewMode, listRows]);
  // Bundles fold newsletters and services in the inbox lists (not Sections, the Feed, search or sender inboxes).
  const bundling = settings?.bundles !== false && route.view === "mail" && route.box === "inbox" && !spec.query && !spec.feed && viewMode !== "sections";
  const rows: ListRow[] = useMemo(() => {
    if (route.view === "sender") return senderRows ?? [];
    if (route.view === "search" || spec.query) return search?.results ?? [];
    if (route.view !== "mail" || isScreener) return [];
    if (viewMode === "sections") return sections.flatMap((s) => (folded.has(s.key) ? [] : s.rows));
    return bundling ? bundleRows(listRows, openBundles) : listRows;
  }, [route.view, senderRows, spec.query, search, isScreener, viewMode, sections, folded, listRows, bundling, openBundles]);

  const cur = Math.min(cursor, Math.max(0, rows.length - 1));
  const openRow = rows[cur] ?? null;
  const openBundle = openRow?.bundle ?? null;
  const openId = openBundle ? null : (openRow?.id ?? null);
  // Which way the reading pane moved: from the row just above (j) or below (k), or from elsewhere.
  const openKey = openId ?? (openBundle ? `bundle:${openBundle.sender}` : null);
  const prevOpen = useRef<{ key: string | null; idx: number }>({ key: null, idx: -1 });
  const direction = useMemo<-1 | 0 | 1>(() => {
    const p = prevOpen.current;
    if (!openKey || p.key === openKey || p.idx < 0) return 0;
    return cur - p.idx === 1 ? 1 : cur - p.idx === -1 ? -1 : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);
  useEffect(() => {
    prevOpen.current = { key: openKey, idx: cur };
  }, [openKey, cur]);
  const openThread = useThread(openId);
  // The rows around the cursor, kept subscribed so j / k / e land on a thread that's already here.
  const neighbors = useMemo(() => {
    const ids: string[] = [];
    for (const d of [1, -1, 2, -2]) {
      const r = rows[cur + d];
      if (r && !r.bundle) ids.push(r.id);
    }
    return ids as Id<"threads">[];
  }, [rows, cur]);
  const preview = openRow && !openRow.bundle ? { subject: openRow.subject, snippet: openRow.snippet, participants: openRow.participants, lastMessageAt: openRow.lastMessageAt } : null;
  const box: Box = route.view === "mail" ? route.box : "inbox";
  const isFeed = !!spec.feed && route.view === "mail";

  const listKey = route.view === "mail" ? `${route.box}:${route.addressId ?? ""}:${spec.key}` : route.view === "sender" ? `s:${route.id}` : route.view;
  useEffect(() => setCursor(0), [listKey]);
  useEffect(() => {
    if (!follow) return;
    const i = rows.findIndex((r) => r.id === follow);
    if (i >= 0) {
      setCursor(i);
      setFollow(null);
    }
  }, [follow, rows]);
  useEffect(() => setSpecIndex(0), [viewMode]);

  // Earlier mail from Resend: one sentence on the echo line when a fetch ends, from any screen.
  useHistoryAnnouncements();

  // ---------- notifications and badge ----------
  // New mail from the thread store's change feed (no separate query re-sent on every arrival). Mail arrives in
  // batches (convex/inbound.ts): one notification per batch, however many messages it holds.
  useEffect(
    () =>
      threadStore.onArrivals((arrivals) => {
        const fresh = arrivals.filter((m) => !["spam", "screener", "archive", "trash"].includes(m.folder) && Date.now() - m.date < 15 * 60_000);
        const newest = fresh[fresh.length - 1];
        if (fresh.length === 1) window.echo.mail.notify({ title: who(newest.from), body: newest.subject || "(no subject)", threadId: newest.threadId });
        else if (newest) {
          const names = [...new Set(fresh.map((m) => who(m.from)))];
          const body = names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
          window.echo.mail.notify({ title: `${fresh.length} new messages`, body, threadId: newest.threadId });
        }
      }),
    [],
  );
  useEffect(() => {
    if (counts) window.echo.mail.setBadge(counts.inbox);
  }, [counts]);
  // Registered once; reads the list through a ref instead of re-registering on every list change.
  const listResults = useRef(list.results);
  listResults.current = list.results;
  useEffect(
    () =>
      window.echo.mail.onOpenThread((id) => {
        setComposeId(null);
        if (id === USAGE_LINK) {
          setSettingsAt({ section: "Usage and limits" });
          setRoute({ view: "settings" });
          return;
        }
        setRoute({ view: "mail", box: "inbox" });
        const i = listResults.current.findIndex((r) => r.id === id);
        if (i >= 0) setCursor(i);
      }),
    [],
  );

  // A shared-inbox reply shows the team who is answering (every 10 s while the window shows).
  useEffect(() => {
    if (!composeId || !replyThread) return;
    void heartbeat({ sessionToken: token, threadId: replyThread, state: "replying" }).catch(() => undefined);
    return () => void heartbeat({ sessionToken: token, threadId: replyThread, state: "viewing" }).catch(() => undefined);
  }, [composeId, replyThread, heartbeat, token]);
  useVisibleInterval(
    () => replyThread && void heartbeat({ sessionToken: token, threadId: replyThread, state: "replying" }).catch(() => undefined),
    10_000,
    !!composeId && !!replyThread,
  );
  useEffect(() => {
    if (!composeId) setReplyThread(null);
  }, [composeId]);

  // Pop-out compose: which drafts have their own window, and what they report back.
  useEffect(() => window.echo.compose.onWindows((ids) => setWindowDrafts(new Set(ids))), []);
  // Offline reading: while online and idle, keep the newest inbox threads ready to read without a connection.
  const prefetched = useRef(new Set<string>());
  useEffect(() => {
    if (!offline.reading || !offline.online || list.status === "LoadingFirstPage" || route.view !== "mail" || route.box !== "inbox") return;
    const cutoff = Date.now() - 30 * 86_400_000;
    const todo = list.results.filter((r) => r.lastMessageAt >= cutoff && !prefetched.current.has(r.id) && !offline.hasThread(r.id)).slice(0, 60);
    if (!todo.length) return;
    let alive = true;
    const t = setTimeout(async () => {
      for (const r of todo) {
        if (!alive) return;
        prefetched.current.add(r.id);
        try {
          // Metadata in the thread store, bodies in their own (loaded only when read offline).
          const v = await convex.query(api.mail.threadMeta, { sessionToken: token, threadId: r.id });
          if (!v) continue;
          offline.rememberThread(r.id, v.lastMessageAt, v);
          for (const m of v.messages) {
            if (m.bodyInStorage) window.echo.files.prefetch("body", [m.id]);
            else {
              const b = await convex.query(api.mail.body, { sessionToken: token, messageId: m.id });
              if (b) offlineBodies.put(m.id, { text: b.text, html: b.html });
            }
          }
        } catch {
          /* next time */
        }
      }
    }, 1500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [offline, list.status, list.results, route, convex, token]);

  // The outbox: drafts sent while offline go out as soon as the connection is back.
  const sendNow = useAction(api.sendActions.send);
  const flushing = useRef(false);
  useEffect(() => {
    if (!offline.online || !offline.outbox.length || flushing.current) return;
    flushing.current = true;
    void (async () => {
      let sent = 0;
      for (const item of offline.outbox) {
        try {
          const r = await sendNow({ sessionToken: token, draftId: item.draftId as Id<"drafts"> });
          if (r.ok) sent++;
          else say(`“${item.subject || "(no subject)"}” didn't send: ${r.error} It's back in Drafts`);
        } catch {
          /* the draft stays in Drafts */
        }
        offline.unqueue(item.draftId);
      }
      flushing.current = false;
      if (sent) say(sent === 1 ? "Back online. Sent the message from your outbox" : `Back online. Sent ${sent} messages from your outbox`);
    })();
  }, [offline, sendNow, token, say]);

  // Ctrl+Shift+A from any app, or New alias in the tray menu.
  useEffect(() => window.echo.onQuickAlias(() => setOverlay("alias")), []);

  // ---------- actions ----------
  const go = useCallback((r: Route) => {
    setComposeId(null);
    setFocus(false);
    setRoute(r);
    if (r.view === "search") requestAnimationFrame(() => searchInput.current?.focus());
  }, []);
  const searchFor = useCallback(
    (q: string) => {
      query.current = q;
      setQuerySeed((s) => ({ q, n: s.n + 1 }));
      go({ view: "search" });
    },
    [go],
  );

  const compose = useCallback(
    async (mode: "new" | ReplyMode, messageId?: Id<"messages"> | null) => {
      if (mode !== "new" && !messageId) return;
      const id = await attempt(() => startDraft({ sessionToken: token, mode, messageId: messageId ?? undefined }));
      if (id) setComposeId(id);
    },
    [attempt, startDraft, token],
  );

  const ids = openBundle ? openBundle.ids : openId ? [openId] : [];
  const toggleBundle = (key: string) => setOpenBundles((b) => (b.has(key) ? new Set([...b].filter((x) => x !== key)) : new Set(b).add(key)));
  const fromFolder = (openRow?.folder ?? "inbox") as Folder;
  const bump = () => focus && setFocusDone((n) => n + 1);
  const done = (mouse?: string) => {
    if (!openRow) return;
    bump();
    if (openRow.folder === "archive" || openRow.folder === "trash" || openRow.folder === "spam") void move(ids, "inbox", { from: fromFolder, label: "Moved to the inbox", mouse });
    else void move(ids, "archive", { from: fromFolder, mouse });
  };
  const later = (mouse?: string) => openRow && openRow.folder !== "later" && (bump(), void move(ids, "later", { from: fromFolder, mouse }));
  const aside = (mouse?: string) => openRow && openRow.folder !== "aside" && (bump(), void move(ids, "aside", { from: fromFolder, mouse }));
  const trash = (mouse?: string) => openRow && openRow.folder !== "trash" && void move(ids, "trash", { from: fromFolder, mouse });
  const toggleStar = (mouse?: string) => openRow && void star(ids, !openRow.starred, mouse);
  const markUnread = () => {
    if (!openRow) return;
    void setUnread(ids, true);
    say("Marked unread");
  };
  const toggleSpam = () => openRow && void spam(ids, openRow.folder !== "spam");
  const purge = () =>
    openRow?.folder === "trash" &&
    void attempt(async () => {
      await deleteForever({ sessionToken: token, threadIds: ids });
      say("Deleted for good");
    });
  const clearSection = (s: Section) => {
    const sIds = s.rows.map((r) => r.id);
    if (sIds.length) void move(sIds, "archive", { from: "inbox", label: `Cleared ${s.label}` });
  };
  const markAllRead = () => {
    const unread = rows.filter((r) => r.unread).map((r) => r.id);
    if (unread.length) void setUnread(unread, false).then(() => say(`Marked ${plural(unread.length, "issue")} read`));
  };
  const sectionOfCursor = () => sections.find((s) => s.rows.some((r) => r.id === openId));
  const last = lastMessageId(openThread);
  // The thread in view, wherever it's shown: the list's open thread, or a thread opened from another screen.
  const printableId = route.view === "thread" ? route.id : openId;
  const printable = !!printableId && !composeId;
  const senderAddress = openThread?.messages.filter((m) => m.direction === "in").at(-1)?.from.address ?? null;

  const step = (d: number) => {
    setCursor((c) => {
      const next = Math.max(0, Math.min(rows.length - 1, c + d));
      if (isFeed && next !== c && rows[c]?.unread) void setUnread([rows[c].id], false);
      return next;
    });
  };
  const nextSpec = () => setSpecIndex((i) => (i + 1) % specs.length);

  const ruleFromMessage = () => {
    if (!senderAddress) return;
    setSettingsAt({ section: "Rules", rule: { from: senderAddress, name: `From ${senderAddress}` } });
    go({ view: "settings" });
  };

  const onQueued = useCallback(
    ({ draftId, sendAt, kind }: { draftId: Id<"drafts">; sendAt: number; kind: "undo" | "later" }) => {
      setComposeId(null);
      const undo = () =>
        void cancelSend({ sessionToken: token, draftId }).then((r) => {
          if (r.ok) {
            setComposeId(draftId);
            say("Back to a draft. Nothing was sent");
          } else say(r.error);
        });
      if (kind === "later") say(`Scheduled for ${new Date(sendAt).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`, undo);
      else say(<SendCountdown at={sendAt} />, undo, Math.max(0, sendAt - Date.now()));
    },
    [cancelSend, say, token],
  );

  const popOut = useCallback(
    (id: Id<"drafts">) => {
      window.echo.compose.popOut(id);
      setComposeId((c) => (c === id ? null : c));
      say("Writing in its own window. This one stays free to read and search");
    },
    [say],
  );
  const composeInWindow = async () => {
    const id = await attempt(() => startDraft({ sessionToken: token, mode: "new" }));
    if (id) popOut(id);
  };
  useEffect(
    () =>
      window.echo.compose.onEvent((e) => {
        if (e.type === "queued") onQueued({ draftId: e.draftId as Id<"drafts">, sendAt: e.sendAt, kind: e.kind });
        else if (e.type === "sent") say("Sent");
        else if (e.type === "open") setComposeId(e.draftId as Id<"drafts">);
      }),
    [onQueued, say],
  );

  // The palette's list is built only while the palette is open.
  const commands = (): Command[] => [
    { group: "Write", label: "Compose", keys: ["C"], run: () => void compose("new") },
    { group: "Write", label: "Compose in a new window", keys: ["Shift", "C"], run: () => void composeInWindow() },
    { group: "Write", label: "Pop out this draft", keys: ["Ctrl", "Shift", "O"], run: () => composeId && popOut(composeId), hidden: !composeId },
    { group: "Write", label: "Reply", keys: ["R"], run: () => void compose("reply", last), hidden: !last },
    { group: "Write", label: "Reply all", keys: ["Shift", "R"], run: () => void compose("replyAll", last), hidden: !last },
    { group: "Write", label: "Forward", keys: ["F"], run: () => void compose("forward", last), hidden: !last },
    { group: "Triage", label: openRow?.folder === "archive" ? "Move to inbox" : "Done", keys: ["E"], run: () => done(), hidden: !openRow },
    { group: "Triage", label: "Reply later", keys: ["L"], run: () => later(), hidden: !openRow },
    { group: "Triage", label: "Set aside", keys: ["A"], run: () => aside(), hidden: !openRow },
    { group: "Triage", label: "Snooze", keys: ["H"], run: () => setOverlay("snooze"), hidden: !openRow },
    { group: "Triage", label: openRow?.starred ? "Unpin" : "Pin", keys: ["P"], run: () => toggleStar(), hidden: !openRow },
    { group: "Triage", label: "Focus mode", keys: ["Shift", "F"], run: () => setFocus(true), hidden: !openRow },
    { group: "Thread", label: "Move to trash", keys: ["#"], run: () => trash(), hidden: !openRow || openRow.folder === "trash" },
    { group: "Thread", label: "Delete for good", run: purge, hidden: openRow?.folder !== "trash" },
    { group: "Thread", label: openRow?.folder === "spam" ? "Not spam" : "Mark as spam", keys: ["!"], run: toggleSpam, hidden: !openRow },
    { group: "Thread", label: "Mark unread", keys: ["U"], run: markUnread, hidden: !openRow },
    { group: "Thread", label: "Move to category", keys: ["M"], run: () => setOverlay("kind"), hidden: !openRow },
    { group: "Thread", label: "Label", keys: ["T"], run: () => setOverlay("label"), hidden: !openRow },
    { group: "Thread", label: "Load images", keys: ["I"], run: () => setLoadImagesKey((k) => k + 1), hidden: !openRow },
    { group: "Thread", label: "New inbox from sender", keys: ["B"], run: () => setOverlay("sender"), hidden: !senderAddress },
    { group: "Thread", label: "Create rule from this message", run: ruleFromMessage, hidden: !senderAddress },
    { group: "Thread", label: "Print", keys: ["Ctrl", "P"], run: () => setOverlay("print"), hidden: !printable },
    { group: "Thread", label: "Save as PDF", run: () => setOverlay("print"), hidden: !printable },
    { group: "Thread", label: "Rename for yourself", keys: ["N"], run: () => setRenameKey((k) => k + 1), hidden: !openId },
    { group: "Thread", label: "Merge with another thread…", keys: ["Shift", "M"], run: () => setOverlay("merge"), hidden: !openId },
    { group: "Thread", label: "All mail with this person", run: () => senderAddress && searchFor(`with:${senderAddress} in:all`), hidden: !senderAddress },
    ...[...BOXES, ...MORE].map((b) => ({ group: "Go to", label: b.label, keys: b.keys, run: () => go({ view: "mail", box: b.box }) })),
    { group: "Go to", label: "Drafts", keys: ["G", "D"], run: () => go({ view: "drafts" }) },
    { group: "Go to", label: "Domains", run: () => go({ view: "domains" }) },
    { group: "Go to", label: "Files", keys: ["G", "F"], run: () => go({ view: "files" }) },
    { group: "Go to", label: "Aliases", run: () => go({ view: "aliases" }) },
    { group: "Go to", label: "Broadcasts", keys: ["G", "B"], run: () => go({ view: "broadcasts" }) },
    { group: "Go to", label: "Lists", run: () => go({ view: "lists" }) },
    { group: "Go to", label: "Contacts", keys: ["G", "P"], run: () => go({ view: "contacts" }) },
    { group: "Go to", label: "Cleanup", keys: ["G", "C"], run: () => go({ view: "cleanup" }) },
    {
      group: "View",
      label: settings?.bundles === false ? "Turn bundles on" : "Turn bundles off",
      run: () => void attempt(() => updateSettings({ sessionToken: token, bundles: settings?.bundles === false })).then(() => say(settings?.bundles === false ? "Bundles on" : "Bundles off")),
    },
    ...(team?.inboxes ?? []).map((t) => ({ group: "Team", label: t.address, run: () => go({ view: "shared", addressId: t.addressId }) })),
    { group: "Account", label: "Import mail", run: () => (setSettingsAt({ section: "Data" }), go({ view: "settings" })) },
    { group: "Account", label: "Export everything", run: () => (setSettingsAt({ section: "Data" }), go({ view: "settings" })) },
    { group: "Account", label: "Two-factor sign-in", run: () => (setSettingsAt({ section: "Account" }), go({ view: "settings" })) },
    { group: "Privacy", label: "New alias", keys: ["Ctrl", "Shift", "A"], run: () => setOverlay("alias") },
    { group: "Go to", label: "Settings", keys: ["Ctrl", ","], run: () => go({ view: "settings" }) },
    ...addresses.map((a) => ({ group: "Inbox", label: a.address, run: () => go({ view: "mail", box: "inbox", addressId: a.id }) })),
    ...senderInboxes.map((s) => ({ group: "Sender", label: s.name, run: () => go({ view: "sender", id: s.id }) })),
    ...(Object.keys(VIEW_LABEL) as ViewMode[]).map((v) => ({
      group: "View",
      label: `${VIEW_LABEL[v]} view`,
      run: () => void attempt(() => updateSettings({ sessionToken: token, viewMode: v })).then(() => say(`${VIEW_LABEL[v]} view`)),
    })),
    { group: "View", label: "New split from a search", run: () => (setSplitDraft({ name: "", query: route.view === "search" ? query.current : "" }), setOverlay("split")) },
    ...splits.map((s) => ({ group: "View", label: `Remove split ${s.name}`, run: () => void attempt(() => removeSplit({ sessionToken: token, id: s.id as Id<"splits"> })) })),
    { group: "Search", label: "Search mail", keys: ["/"], run: () => go({ view: "search" }) },
    { group: "Help", label: "Keyboard shortcuts", keys: ["?"], run: () => setOverlay("keys") },
    { group: "Help", label: "Keyboard lessons", run: () => void updateSettings({ sessionToken: token, onboarded: false }) },
    { group: "Account", label: "Reconnect Resend", run: () => setOverlay("reconnect") },
    { group: "Account", label: "Sign out", keys: ["Ctrl", "Q"], run: () => void signOut() },
    { group: "Account", label: "Sign out everywhere", run: () => void signOut(true) },
  ];

  const listView = (route.view === "mail" && !isScreener) || route.view === "search" || route.view === "sender";
  const numberKeys: Record<string, () => void> = {};
  if (listView && route.view === "mail" && specs.length > 1) specs.slice(0, 9).forEach((_, i) => (numberKeys[String(i + 1)] = () => setSpecIndex(i)));
  useKeys(
    {
      "mod+k": () => setOverlay("palette"),
      "mod+q": () => void signOut(),
      "mod+,": () => go({ view: "settings" }),
      "mod+shift+a": () => setOverlay("alias"),
      "?": () => setOverlay("keys"),
      // On Contacts, C writes to the open contact and / finds a contact; the page handles both.
      c: () => route.view !== "contacts" && void compose("new"),
      "shift+c": () => void composeInWindow(),
      "/": () => route.view !== "contacts" && go({ view: "search" }),
      "g i": () => go({ view: "mail", box: "inbox" }),
      "g l": () => go({ view: "mail", box: "later" }),
      "g x": () => go({ view: "mail", box: "aside" }),
      "g z": () => go({ view: "mail", box: "snoozed" }),
      "g r": () => go({ view: "mail", box: "screener" }),
      "g s": () => go({ view: "mail", box: "starred" }),
      "g t": () => go({ view: "mail", box: "sent" }),
      "g a": () => go({ view: "mail", box: "archive" }),
      "g !": () => go({ view: "mail", box: "spam" }),
      "g #": () => go({ view: "mail", box: "trash" }),
      "g d": () => go({ view: "drafts" }),
      "g b": () => go({ view: "broadcasts" }),
      "g f": () => go({ view: "files" }),
      "mod+p": () => printable && setOverlay("print"),
      "g p": () => go({ view: "contacts" }),
      "g c": () => go({ view: "cleanup" }),
      z: () => undoLast(),
      ...(listView
        ? {
            ...numberKeys,
            j: () => step(1),
            k: () => step(-1),
            ArrowDown: () => step(1),
            ArrowUp: () => step(-1),
            " ": () => isFeed && step(1),
            Tab: () => specs.length > 1 && nextSpec(),
            o: () => isFeed && setFocus(true),
            Enter: () => (openBundle ? toggleBundle(openBundle.key) : focus ? void compose("reply", last) : isFeed ? setFocus(true) : undefined),
            e: () => done(),
            l: () => later(),
            a: () => aside(),
            h: () => openRow && setOverlay("snooze"),
            "#": () => trash(),
            "!": toggleSpam,
            s: () => toggleStar(),
            p: () => toggleStar(),
            u: () =>
              openBundle
                ? (document.querySelector("[data-unsubscribe-target=bundle]") as HTMLButtonElement | null)?.click()
                : isFeed
                  ? (document.querySelector("[data-unsubscribe]") as HTMLButtonElement | null)?.click()
                  : markUnread(),
            i: () => setLoadImagesKey((k) => k + 1),
            m: () => openRow && setOverlay("kind"),
            n: () => openId && setRenameKey((k) => k + 1),
            "shift+m": () => openId && setOverlay("merge"),
            t: () => openRow && setOverlay("label"),
            b: () => senderAddress && setOverlay("sender"),
            r: () => void compose("reply", last),
            "shift+r": () => void compose("replyAll", last),
            f: () => void compose("forward", last),
            "shift+f": () => openRow && setFocus((x) => !x),
            "shift+e": () => (viewMode === "sections" ? sectionOfCursor() && clearSection(sectionOfCursor()!) : isFeed ? markAllRead() : undefined),
            "[": () => viewMode === "sections" && sectionOfCursor() && setFolded((f) => new Set(f).add(sectionOfCursor()!.key)),
            "]": () => viewMode === "sections" && setFolded(new Set()),
            Escape: () =>
              focus ? setFocus(false) : openBundles.size ? setOpenBundles(new Set()) : route.view === "search" || route.view === "sender" ? go({ view: "mail", box: "inbox" }) : undefined,
          }
        : { Escape: () => route.view !== "domains" && route.view !== "aliases" && route.view !== "lists" && route.view !== "broadcasts" && route.view !== "cleanup" && route.view !== "files" && go({ view: "mail", box: "inbox" }) }),
    },
    // Onboarding takes the keyboard while it's showing.
    {
      enabled: !composeId && overlay === null && !(settings && !settings.onboarded),
      // "g" then a letter: start loading the screen it may open.
      onPrefix: (k) => k === "g" && CHORD_SCREENS.forEach((x) => x.preload()),
    },
  );
  useKeys({ Escape: () => setOverlay(null) }, { enabled: overlay === "keys" || overlay === "reconnect" || overlay === "split", inFields: ["Escape"] });
  useKeys({ "mod+s": () => (setSplitDraft({ name: "", query: query.current }), setOverlay("split")) }, { enabled: route.view === "search" && hasQuery, inFields: ["mod+s"] });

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
  const sender = route.view === "sender" ? senderInboxes.find((s) => s.id === route.id) : undefined;
  const crumb =
    route.view === "mail"
      ? `/ ${BOX_LABEL[route.box].toLowerCase()} / ${route.addressId ? (address?.address ?? "") : viewMode !== "classic" ? `${viewMode} / ${spec.label.toLowerCase()}` : "all"}`
      : route.view === "sender"
        ? `/ senders / ${sender?.name ?? ""}`
        : route.view === "shared"
          ? `/ team / ${team?.inboxes.find((t) => t.addressId === route.addressId)?.address ?? ""}`
          : `/ ${route.view}`;

  const threadActions = openRow && (
    <>
      <Button className="s" keys={["E"]} onClick={() => done("E")}>
        {openRow.folder === "archive" || openRow.folder === "trash" || openRow.folder === "spam" ? "To inbox" : "Done"}
      </Button>
      {openRow.folder !== "later" && (
        <Button className="s" keys={["L"]} onClick={() => later("L")}>
          Later
        </Button>
      )}
      <Button className="s" keys={["H"]} onClick={() => setOverlay("snooze")}>
        Snooze
      </Button>
      {openRow.folder !== "aside" && (
        <Button className="s" keys={["A"]} onClick={() => aside("A")}>
          Aside
        </Button>
      )}
      {openRow.folder === "trash" ? (
        <Button className="s" onClick={purge}>
          Delete for good
        </Button>
      ) : (
        <Button className="s ghost" keys={["#"]} onClick={() => trash("#")}>
          Trash
        </Button>
      )}
    </>
  );

  const threadView = openId ? (
    <ThreadView
      threadId={openId}
      direction={direction}
      preview={preview}
      position={`${cur + 1} / ${rows.length}${route.view === "mail" && list.status === "CanLoadMore" ? "+" : ""}`}
      onReply={(m, id) => void compose(m, id)}
      actions={threadActions}
      loadImagesKey={loadImagesKey}
      onKind={() => setOverlay("kind")}
      onSearch={searchFor}
      onPrint={() => setOverlay("print")}
      renameKey={renameKey}
      onCompose={(id) => setComposeId(id)}
      onOpenThread={(id) => setFollow(id)}
    />
  ) : null;

  const bundlePane = openBundle ? (
    <BundlePane
      bundle={openBundle}
      direction={direction}
      actions={
        <>
          {threadActions}
          <BundleUnsubscribe sender={openBundle.sender} />
        </>
      }
      onToggle={() => toggleBundle(openBundle.key)}
      onCleanup={() => go({ view: "cleanup" })}
      onOpen={(id) => {
        setOpenBundles((b) => new Set(b).add(openBundle.key));
        requestAnimationFrame(() => setCursor((c) => c + 1 + openBundle.ids.indexOf(id)));
      }}
    />
  ) : null;

  const rightPane = composeId ? (
    <Compose
      key={composeId}
      draftId={composeId}
      onClose={() => setComposeId(null)}
      onQueued={onQueued}
      onPopOut={() => popOut(composeId)}
      onSent={(threadId) => {
        setComposeId(null);
        const i = rows.findIndex((r) => r.id === threadId);
        if (i >= 0) setCursor(i);
      }}
    />
  ) : (
    (bundlePane ?? threadView ?? <NothingOpen count={rows.length} noun={route.view === "search" ? "result" : "thread"} />)
  );

  // Only "no addresses" once the list has loaded; while it loads the inbox stays blank rather than asking for setup.
  const noAddresses = addressList !== undefined && addressList.length === 0;
  const inboxZero =
    route.view === "mail" && route.box === "inbox" && !route.addressId && !spec.query && !spec.kinds && list.status !== "LoadingFirstPage" && list.results.length === 0;
  const doneToday = settings?.doneToday;
  const addressEmpty = route.view === "mail" && !!route.addressId && box === "inbox" && list.status !== "LoadingFirstPage" && list.results.length === 0;
  // An empty folder is one centered page across the sheet, not an empty list beside an empty reading pane.
  const folderEmpty =
    route.view === "mail" && !route.addressId && !!EMPTY[box] && !spec.query && !spec.kinds && list.status !== "LoadingFirstPage" && list.results.length === 0;

  const sharedCompose = (id: Id<"drafts">, threadId?: Id<"threads">) => {
    setComposeId(id);
    if (threadId) setReplyThread(threadId);
  };

  // Stable props for the memoized list, so it re-renders only when what it shows changes.
  const pickRow = useCallback((i: number) => {
    setComposeId(null);
    setCursor(i);
  }, []);
  const toTop = useCallback(() => setCursor(0), []);
  const leaveSearch = useCallback(() => go({ view: "mail", box: "inbox" }), [go]);
  const listLoadMore = list.loadMore;
  const loadMore = useCallback(() => listLoadMore(100), [listLoadMore]);
  const noMatches = (route.view === "search" || !!spec.query) && !!search && search.results.length === 0;
  const nothingIn =
    rows.length === 0 && list.status !== "LoadingFirstPage" ? (spec.kinds ? spec.label.toLowerCase() : route.view === "sender" ? "this inbox yet" : BOX_LABEL[box].toLowerCase()) : null;
  const listFooter = useMemo(
    () =>
      noMatches ? <div className="p-6 d3">No mail matches. Try fewer words or another operator.</div> : nothingIn !== null ? <div className="p-6 d3">Nothing in {nothingIn}.</div> : null,
    [noMatches, nothingIn],
  );

  let body: React.ReactNode;
  if (composeId && (route.view === "shared" || route.view === "contacts" || route.view === "cleanup" || route.view === "lists" || route.view === "broadcasts" || route.view === "thread")) body = <div className="panes">{rightPane}</div>;
  else if (route.view === "shared") body = <SharedInboxScreen key={route.addressId} addressId={route.addressId} onCompose={sharedCompose} />;
  else if (route.view === "contacts")
    body = (
      <ContactsScreen
        actions={{
          onWrite: (to) => void attempt(() => startDraft({ sessionToken: token, mode: "new", to })).then((id) => id && setComposeId(id)),
          onSearch: searchFor,
          onOpenThread: (id) => go({ view: "thread", id: id as Id<"threads">, back: "contacts" }),
        }}
      />
    );
  else if (route.view === "cleanup")
    body = (
      <CleanupScreen
        actions={{
          onSearch: searchFor,
          onOpenThread: (id) => go({ view: "thread", id: id as Id<"threads">, back: "cleanup" }),
          onSenderInbox: (id) => go({ view: "sender", id }),
        }}
      />
    );
  else if (route.view === "lists" || route.view === "broadcasts")
    body = (
      <div className="pane">
        <div className="tabs" role="tablist" aria-label="Broadcasts">
          <button role="tab" aria-selected={route.view === "broadcasts"} className={`tab ${route.view === "broadcasts" ? "on" : ""}`} onClick={() => go({ view: "broadcasts" })}>
            Broadcasts
          </button>
          <button role="tab" aria-selected={route.view === "lists"} className={`tab ${route.view === "lists" ? "on" : ""}`} onClick={() => go({ view: "lists" })}>
            Lists
          </button>
        </div>
        {route.view === "lists" ? <ListsScreen /> : <BroadcastsScreen onOpenThread={(id) => go({ view: "thread", id })} />}
      </div>
    );
  else if (route.view === "thread")
    body = (
      <div className="panes">
        <ThreadView
          threadId={route.id}
          position=""
          onReply={(m, id) => void compose(m, id)}
          actions={
            <Button className="s" keys={["Esc"]} onClick={() => go({ view: route.back ?? "broadcasts" })}>
              Back
            </Button>
          }
          loadImagesKey={loadImagesKey}
          onSearch={searchFor}
          onPrint={() => setOverlay("print")}
          onCompose={(id) => setComposeId(id)}
          onOpenThread={(id) => go({ view: "thread", id, back: route.back })}
        />
      </div>
    );
  else if (route.view === "files") body = <FilesScreen actions={{ onOpenThread: (id) => go({ view: "thread", id, back: "files" }) }} />;
  else if (route.view === "domains") body = <Domains />;
  else if (route.view === "aliases") body = <AliasesScreen onNew={() => setOverlay("alias")} onSearch={searchFor} />;
  else if (route.view === "settings")
    body = (
      <SettingsScreen
        onReconnect={() => setOverlay("reconnect")}
        initial={settingsAt.section}
        rulePrefill={settingsAt.rule}
      />
    );
  else if (isScreener && !composeId) body = <Screener onOpen={(sender) => searchFor(`in:screener from:${sender}`)} />;
  else if (inboxZero && !composeId && addressList === undefined) body = <div className="pane" aria-busy />;
  else if (inboxZero && !composeId)
    body = (
      <div className="pane stage">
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
              <p className="m-0 text-[14px] text-ink-soft">
                {doneToday?.count
                  ? `${plural(doneToday.count, "thread")} cleared today${doneToday.lastAt - doneToday.firstAt > 60_000 ? ` in ${Math.round((doneToday.lastAt - doneToday.firstAt) / 60_000)} minutes` : ""}.`
                  : "Every thread is done. New mail shows up here live."}
              </p>
              <div className="mt-5 flex gap-2.5">
                {!!counts?.later && (
                  <Button keys={["G", "L"]} onClick={() => go({ view: "mail", box: "later" })}>
                    Reply later · {counts.later}
                  </Button>
                )}
                {!!counts?.screener && (
                  <Button keys={["G", "R"]} onClick={() => go({ view: "mail", box: "screener" })}>
                    Screener · {counts.screener}
                  </Button>
                )}
                <Button keys={["C"]} onClick={() => void compose("new")}>
                  Compose
                </Button>
              </div>
              {!!counts?.snoozed && <span className="d3 mt-4">{plural(counts.snoozed, "snoozed thread")} will come back on their own</span>}
            </>
          )}
        </div>
      </div>
    );
  else if (folderEmpty && !composeId) body = <EmptyStage {...EMPTY[box]!} />;
  else if (addressEmpty && !composeId && address)
    body = (
      <EmptyStage
        shape="ring"
        title="Nothing here yet"
        text={
          <>
            Mail sent to <span className="mono text-ink">{address.address}</span> lands here, and in Inbox with the rest.
          </>
        }
        keys={[[["C"], "compose from it"], [["G", "I"], "all inboxes"]]}
      />
    );
  else if (route.view === "drafts" && drafts?.length === 0 && !offline.outbox.length && !composeId)
    body = <EmptyStage shape="dashed-square" title="No drafts" text="Anything you start and leave is kept here, and so is mail scheduled to send later." keys={[[["C"], "compose"], [["Esc"], "in compose keeps a draft"]]} />;
  else if (route.view === "drafts")
    body = (
      <div className="panes">
        <div className="pane list">
          <div className="ph">
            <span className="pt">Drafts</span>
            <span className="mono d3">{drafts ? `${plural(drafts.filter((d) => !d.sendAt).length, "draft")} · ${drafts.filter((d) => d.sendAt).length} scheduled` : ""}{offline.outbox.length ? ` · ${offline.outbox.length} in the outbox` : ""}</span>
          </div>
          <div className="scroll pt-1.5">
            {offline.outbox.map((o) => (
              <div key={`out-${o.draftId}`} className="r outbox">
                <i className="g person" style={{ border: "1px dashed var(--ink)", background: "none" }} aria-hidden />
                <div className="a">
                  <span className="f">{o.to || "(no recipients)"}</span>
                  <span className="tg h">waits for a connection</span>
                  <span className="mono d3 t">{shortTime(o.at)}</span>
                </div>
                <div className="b flex items-center gap-2">
                  <b className="truncate">{o.subject || "(no subject)"}</b>
                  <span className="flex-1" />
                  <button className="btn s ghost" onClick={() => (offline.unqueue(o.draftId), say("Taken out of the outbox. It's a draft again"))}>
                    Keep as draft
                  </button>
                </div>
              </div>
            ))}
            {(drafts ?? []).filter((d) => !offline.outbox.some((o) => o.draftId === d.id)).map((d) => (
              <button
                key={d.id}
                className={`r ${d.id === composeId ? "sel cur" : ""}`}
                onClick={() => (windowDrafts.has(d.id) ? window.echo.compose.popOut(d.id) : setComposeId(d.id))}
                title={windowDrafts.has(d.id) ? "Open in its own window. Click to bring it forward" : undefined}
              >
                <i className="g person" style={{ border: "1px dashed var(--ink-faint)", background: "none" }} aria-hidden />
                <div className="a">
                  <span className="f">{d.to || "(no recipients)"}</span>
                  {d.error && <span className="tg h">not sent</span>}
                  {d.sendAt && <span className="tg h">{d.sendKind === "later" ? `sends ${shortTime(d.sendAt)}` : "sending"}</span>}
                  {windowDrafts.has(d.id) && <span className="tg x">in its own window</span>}
                  <span className="mono d3 t">{shortTime(d.updatedAt)}</span>
                </div>
                <div className="b">
                  <b>{d.subject || "(no subject)"}</b> <span>— {d.error ?? d.snippet}</span>
                </div>
              </button>
            ))}
            {drafts?.length === 0 && <div className="p-6 d3">No drafts. Press C to write one.</div>}
          </div>
        </div>
        {composeId ? rightPane : <NothingOpen text="Pick a draft to keep writing" />}
      </div>
    );
  else if (isFeed && !composeId)
    body = (
      <div className="pane">
        <ModeTabs specs={specs} current={specIndex} byKind={counts?.byKind} mode={viewMode} onPick={setSpecIndex} />
        <FeedView rows={rows} cursor={cur} onPick={(i) => setCursor(i)} onOpen={() => setFocus(true)} />
      </div>
    );
  else
    body = (
      <div className="panes">
        <div className="pane list">
          {route.view === "search" ? (
            <SearchBox
              inputRef={searchInput}
              current={query}
              seed={querySeed}
              onSettled={setDebounced}
              onHasQuery={setHasQuery}
              onLeave={leaveSearch}
              onEnterList={toTop}
              meta={search && <span className="mono d3">{`${search.results.length}${search.results.length >= 60 ? "+" : ""} · ${searchMs ?? 0} ms`}</span>}
            />
          ) : route.view === "sender" && sender ? (
            <SenderInboxHeader inbox={sender} count={rows.length} onDeleted={() => go({ view: "mail", box: "inbox" })} />
          ) : viewMode !== "classic" && viewMode !== "sections" ? (
            <ModeTabs
              specs={specs}
              current={specIndex}
              byKind={counts?.byKind}
              mode={viewMode}
              onPick={setSpecIndex}
              onAddSplit={() => (setSplitDraft({ name: "", query: "" }), setOverlay("split"))}
              onRemoveSplit={(id) => void attempt(() => removeSplit({ sessionToken: token, id: id as Id<"splits"> })).then(() => say("Split removed"))}
            />
          ) : (
            <div className="ph">
              <span className="pt">{address ? address.address : BOX_LABEL[box]}</span>
              {box === "inbox" && counts && <span className="mono d3">{address ? (counts.byAddress[address.id] ?? 0) : counts.inbox} unread</span>}
              {BOX_NOTE[box] && <span className="mono d3 truncate">{BOX_NOTE[box]}</span>}
              {viewMode === "sections" && (
                <span className="echo-hint mono d3 ml-auto">
                  <Kbd keys={["["]} />
                  <Kbd keys={["]"]} /> fold
                </span>
              )}
            </div>
          )}
          {(route.view === "search" || spec.query) && search?.errors.length ? <div className="note mx-3 mt-3">{search.errors[0]}</div> : null}
          {route.view === "search" && !debounced ? (
            <div className="flex flex-col gap-1.5 p-5 text-[12.5px] text-ink-soft">
              <span className="d3 mb-1">Operators</span>
              <span className="mono">from: to: with: subject: alias: label:</span>
              <span className="mono">has:attachment is:unread is:starred</span>
              <span className="mono">in:inbox in:later in:done in:sent in:spam in:all</span>
              <span className="mono">before:2026-11-01 after:30d</span>
              <span className="mt-3">
                <Kbd keys={["Ctrl", "S"]} /> saves a search as a split
              </span>
            </div>
          ) : viewMode === "sections" && route.view === "mail" ? (
            <SectionsList
              sections={sections}
              folded={folded}
              onToggle={(k) => setFolded((f) => (f.has(k) ? new Set([...f].filter((x) => x !== k)) : new Set(f).add(k)))}
              cursorId={openId}
              openId={composeId ? null : openId}
              onPick={(id) => {
                setComposeId(null);
                setCursor(rows.findIndex((r) => r.id === id));
              }}
              onClear={clearSection}
            />
          ) : (
            <ThreadList
              listKey={`${route.view}:${route.view === "mail" ? `${route.box}:${route.addressId ?? ""}:${spec.key}` : route.view === "search" ? debounced : route.view === "sender" ? route.id : ""}`}
              rows={rows}
              cursor={cur}
              openId={composeId ? null : openId}
              highlight={highlight}
              onPick={pickRow}
              onEndReached={route.view === "mail" && list.status === "CanLoadMore" ? loadMore : undefined}
              footer={listFooter}
            />
          )}
        </div>
        {!sleeping && rightPane}
      </div>
    );

  // The sidebar's handlers, stable for its whole life (they call the latest closures), so it can skip re-rendering.
  const sideLatest = useRef({ go, compose, composeInWindow, signOut, searchFor, setOverlay, setSettingsAt, reorderSenders, token });
  sideLatest.current = { go, compose, composeInWindow, signOut, searchFor, setOverlay, setSettingsAt, reorderSenders, token };
  const sideActions = useMemo<SideActions>(
    () => ({
      go: (r) => sideLatest.current.go(r),
      composeNew: (inWindow) => void (inWindow ? sideLatest.current.composeInWindow() : sideLatest.current.compose("new")),
      reconnect: () => sideLatest.current.setOverlay("reconnect"),
      signOut: () => void sideLatest.current.signOut(),
      searchLabel: (l) => sideLatest.current.searchFor(`label:"${l}" in:all`),
      openSettings: (section) => (sideLatest.current.setSettingsAt({ section }), sideLatest.current.go({ view: "settings" })),
      reorderSenders: (ids) => void sideLatest.current.reorderSenders({ sessionToken: sideLatest.current.token, ids }),
    }),
    [],
  );
  // In idle time after the window opens, fetch the screens that load on demand, so they open without a gap.
  useEffect(() => {
    const t = setTimeout(() => LAZY.forEach((x) => x.preload()), 3000);
    return () => clearTimeout(t);
  }, []);

  const limit = useQuery(api.usage.status, { sessionToken: token });
  // Once a day, a desktop notification when Free's daily 100 is down to 5 (receiving stops at 0).
  useEffect(() => {
    if (!limit || limit.kind !== "daily" || !limit.notify || limit.left > 5) return;
    const key = `echomail.lowQuota.${limit.day}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      /* without storage, notify anyway */
    }
    window.echo.mail.notify({
      title: limit.stopped ? "Resend stopped today's mail" : `${limit.left} emails left today`,
      body: limit.stopped ? "Free accounts start again at midnight UTC." : "Your Resend Free plan stops receiving at 100 a day. It resets at midnight UTC.",
      threadId: USAGE_LINK,
    });
  }, [limit]);
  const hints: [string[], string][] = composeId
    ? [[["Ctrl", "↵"], "send"], [["Ctrl", "⇧", "↵"], "later"], [["Ctrl", "⇧", "O"], "pop out"], [["Ctrl", ";"], "template"], [["Esc"], "keep as draft"]]
    : focus
      ? [[["↵"], "reply"], [["E"], "done"], [["L"], "later"], [["H"], "snooze"], [["A"], "aside"], [["Esc"], "leave focus"]]
      : isScreener
        ? [[["Y"], "approve"], [["N"], "block"], [["F"], "into Feed"], [["R"], "into Records"]]
        : isFeed
          ? [[["Space"], "next issue"], [["↵"], "open"], [["U"], "unsubscribe"], [["Tab"], "next stream"]]
          : route.view === "shared"
            ? SHARED_HINTS
            : route.view === "contacts"
              ? [[["J", "K"], "move"], [["N"], "rename"], [["C"], "write"], [["/"], "find"]]
            : route.view === "cleanup"
              ? [[["X"], "select"], [["U"], "unsubscribe"], [["E"], "clear inbox"], [["!"], "block"], [["↵"], "all their mail"]]
            : openBundle
              ? [[["E"], "clear bundle"], [["U"], "unsubscribe"], [["↵"], openBundle.expanded ? "fold" : "open"], [["Z"], "undo"]]
            : route.view === "lists"
              ? [[["J", "K"], "move"], [["N"], "add contacts"], [["Ctrl", "K"], "commands"]]
              : route.view === "broadcasts"
                ? [[["N"], "new"], [["Ctrl", "↵"], "send"], [["Ctrl", "⇧", "↵"], "schedule"], [["J", "K"], "move"]]
          : route.view === "aliases"
            ? [[["X"], "turn off"], [["Y"], "copy"], [["D"], "change destination"], [["Ctrl", "Shift", "A"], "new, from anywhere"]]
            : route.view === "files"
              ? [[["/"], "find"], [["↵"], "open"], [["S"], "save"], [["T"], "show the email"]]
            : route.view === "domains"
              ? [[["N"], "add"], [["V"], "check now"], [["1"], "copy a record"]]
            : route.view === "settings"
              ? [[["1"], "…9 sections"], [["Esc"], "close"]]
              : listView
                ? [[["E"], "done"], [["L"], "later"], [["H"], "snooze"], [["R"], "reply"], [["/"], "search"], [["Ctrl", "K"], "commands"]]
                : [[["C"], "compose"], [["Ctrl", "K"], "commands"]];

  return (
    <div className="app relative">
      <TitleBar crumb={focus ? "/ focus" : crumb} />
      <div className="flex min-h-0 pr-2">
        {!focus && (
          <Sidebar
            username={username}
            route={route}
            aliasesOn={aliasesOn ?? 0}
            resend={needsReconnect ? "reconnect" : me?.resend?.kind === "apiKey" ? "API key" : "connected"}
            counts={counts}
            showScreener={!!settings?.screener}
            moreFolded={moreFolded}
            setMoreFolded={setMoreFolded}
            addresses={addresses}
            senderInboxes={senderInboxes}
            team={team}
            act={sideActions}
          />
        )}
        <main className={`sheet relative flex min-w-0 flex-1 flex-col ${focus ? "ml-2" : ""}`}>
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
          {focus && !composeId ? (
            openId ? (
              <div className="pane">
                <ThreadView
                  threadId={openId}
                  preview={preview}
                  position={`${cur + 1} / ${rows.length}`}
                  onReply={(m, id) => void compose(m, id)}
                  actions={
                    <>
                      <Button className="s" variant="primary" keys={["↵"]} onClick={() => void compose("reply", last)}>
                        Reply
                      </Button>
                      {threadActions}
                    </>
                  }
                  loadImagesKey={loadImagesKey}
                  onKind={() => setOverlay("kind")}
                  onSearch={searchFor}
                />
              </div>
            ) : (
              <div className="pane empty">
                <div className="flex flex-col items-center gap-3">
                  <h1 className="m-0 text-[40px] font-semibold tracking-[-0.04em]">All clear</h1>
                  <Button onClick={() => setFocus(false)} keys={["Esc"]}>
                    Leave focus
                  </Button>
                </div>
              </div>
            )
          ) : (
            // Screens that load on demand render nothing until their chunk is in (usually preloaded already): no spinner.
            <Suspense fallback={null}>{body}</Suspense>
          )}
        </main>
      </div>
      {!sleeping && <ThreadPrefetch ids={neighbors} />}
      <footer className="echo" role="status" aria-live="polite">
        <OfflineStatusBadge />
        <EchoLine
          idle={
            focus ? (
              <span>
                {focusDone} done · {counts?.later ?? 0} left for later
              </span>
            ) : (
              listView &&
              rows.length > 0 && (
                <span>
                  {isFeed ? "issue" : "thread"} {cur + 1} of {rows.length}
                </span>
              )
            )
          }
        />
        <span className="flex-1" />
        {limit && (
          <button
            className="echo-limit"
            title="Open Usage and limits"
            onClick={() => (setSettingsAt({ section: "Usage and limits" }), go({ view: "settings" }))}
          >
            {limit.stopped
              ? `Resend stopped ${limit.kind === "daily" ? "today's" : "this month's"} mail`
              : `${limit.pct}% of ${limit.kind === "daily" ? "today's" : "this month's"} Resend limit · ${limit.left} left`}
          </button>
        )}
        {hints.map(([keys, label]) => (
          <span key={label} className="echo-hint">
            <Kbd keys={keys} />
            {label}
          </span>
        ))}
      </footer>
      {overlay === "palette" && <Palette commands={commands()} onClose={() => setOverlay(null)} />}
      {overlay === "keys" && <KeyMap onClose={() => setOverlay(null)} />}
      {overlay === "snooze" && openRow && (
        <WhenPicker title="Snooze until" onClose={() => setOverlay(null)} onPick={(at, label) => (bump(), void snooze(ids, at, fromFolder, label))} />
      )}
      {overlay === "kind" && openRow && <KindPicker current={openRow.kind} onClose={() => setOverlay(null)} onPick={(k, forSender) => void setKind(ids, k, forSender)} />}
      {overlay === "label" && openRow && (
        <LabelPicker current={openRow.labels} known={counts?.labels ?? []} onClose={() => setOverlay(null)} onDone={(add, remove) => void labels(ids, add, remove)} />
      )}
      {overlay === "sender" && senderAddress && (
        <NewSenderInbox address={senderAddress} onClose={() => setOverlay(null)} onCreated={(id) => (setOverlay(null), go({ view: "sender", id }))} />
      )}
      <Suspense fallback={null}>
        {overlay === "alias" && <NewAliasSheet onClose={() => setOverlay(null)} />}
        {overlay === "print" && printableId && <PrintSheet threadId={printableId} onClose={() => setOverlay(null)} />}
      </Suspense>
      {overlay === "merge" && openId && openThread && <MergePicker threadId={openId} subject={openThread.subject} onClose={() => setOverlay(null)} onMerged={() => setFollow(openId)} />}
      {overlay === "split" && (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setOverlay(null)}>
          <form
            className="dialog flex flex-col gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await attempt(() => createSplit({ sessionToken: token, name: splitDraft.name, query: splitDraft.query }));
              if (!ok) return;
              setOverlay(null);
              await attempt(() => updateSettings({ sessionToken: token, viewMode: "split" }));
              go({ view: "mail", box: "inbox" });
              say(`Split “${splitDraft.name}” added. Tab cycles splits`);
            }}
          >
            <b className="font-semibold">New split</b>
            <p className="m-0 text-[12.5px] text-ink-soft">A split shows inbox mail that matches a search, as its own tab in the Split view.</p>
            <div className="inp">
              <input autoFocus placeholder="Name, e.g. Clients" value={splitDraft.name} onChange={(e) => setSplitDraft((s) => ({ ...s, name: e.target.value }))} aria-label="Split name" />
            </div>
            <div className="inp mono">
              <input placeholder="from:@northwind.studio" value={splitDraft.query} onChange={(e) => setSplitDraft((s) => ({ ...s, query: e.target.value }))} aria-label="Split search" />
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" keys={["↵"]} disabled={!splitDraft.name.trim() || !splitDraft.query.trim()}>
                Add split
              </Button>
              <Button variant="ghost" onClick={() => setOverlay(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}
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
      <Suspense fallback={null}>
        {settings && !settings.onboarded && (
          <Onboarding
            onDone={() => {
              void updateSettings({ sessionToken: token, onboarded: true });
              say("Lessons done. Press ? any time for the full keyboard map");
            }}
          />
        )}
      </Suspense>
    </div>
  );
}


/** Unsubscribe for the bundle's sender, using the newest list header they sent. */
function BundleUnsubscribe({ sender }: { sender: string }) {
  const { token } = useMail();
  const s = useQuery(api.cleanup.sender, { sessionToken: token, address: sender });
  return <UnsubscribeButton target={s?.unsubscribe ?? null} data="bundle" />;
}

type SideActions = {
  go(r: Route): void;
  composeNew(inWindow: boolean): void;
  reconnect(): void;
  signOut(): void;
  searchLabel(label: string): void;
  openSettings(section: SectionName): void;
  reorderSenders(ids: Id<"senderInboxes">[]): void;
};
type Counts = FunctionReturnType<typeof api.mail.counts>;

/** Folders, inboxes, senders, labels and team. Memoized: moving through the list doesn't touch it. */
const Sidebar = memo(function Sidebar({
  username,
  route,
  aliasesOn,
  resend,
  counts,
  showScreener,
  moreFolded,
  setMoreFolded,
  addresses,
  senderInboxes,
  team,
  act,
}: {
  username: string | undefined;
  route: Route;
  aliasesOn: number;
  resend: "connected" | "API key" | "reconnect";
  counts: Counts | undefined;
  showScreener: boolean;
  moreFolded: boolean;
  setMoreFolded: React.Dispatch<React.SetStateAction<boolean>>;
  addresses: FunctionReturnType<typeof api.domains.addresses>;
  senderInboxes: FunctionReturnType<typeof api.senderInboxes.list>;
  team: FunctionReturnType<typeof api.shared.mine> | undefined;
  act: SideActions;
}) {
  // The everyday folders stay; the rest fold under More. A folded one still shows while open or when spam needs a look.
  const boxItem = (box: Box, main: boolean, n?: number, promote = false) => ({
    key: box,
    label: BOX_LABEL[box],
    main,
    n,
    promote,
    on: route.view === "mail" && route.box === box && !route.addressId,
    go: () => act.go({ view: "mail", box }),
  });
  const sideItems = [
    boxItem("inbox", true, counts?.inbox),
    boxItem("later", true, counts?.later),
    boxItem("snoozed", true, counts?.snoozed),
    ...(showScreener || counts?.screener ? [boxItem("screener", true, counts?.screener)] : []),
    { key: "drafts", label: "Drafts", main: true, n: (counts?.drafts ?? 0) + (counts?.scheduled ?? 0), promote: false, on: route.view === "drafts", go: () => act.go({ view: "drafts" }) },
    boxItem("sent", true),
    boxItem("aside", false, counts?.aside),
    boxItem("starred", false),
    boxItem("archive", false),
    boxItem("spam", false, counts?.spam, !!counts?.spam),
    boxItem("trash", false),
  ];
  const onGo = (view: "domains" | "aliases" | "settings") => act.go({ view });
  // The open folder's keycap is one element that slides to whichever folder is picked, like the list's lift.
  const nav = useRef<HTMLElement>(null);
  const [keycap, setKeycap] = useState<{ y: number; h: number; moved: boolean } | null>(null);
  useLayoutEffect(() => {
    const on = nav.current?.querySelector<HTMLElement>(".si.on");
    const next = on ? { y: on.offsetTop, h: on.offsetHeight } : null;
    setKeycap((cur) => {
      if (!next) return !cur || cur.h === 0 ? cur : { ...cur, h: 0 }; // unchanged when already hidden: no update loop
      if (cur && cur.y === next.y && cur.h === next.h) return cur;
      return { ...next, moved: !!cur && cur.h > 0 }; // the first placement doesn't slide in from the top
    });
  });
  return (
    <nav className="side" aria-label="Mailboxes" ref={nav}>
        {keycap && keycap.h > 0 && <div className={keycap.moved ? "keycap moving" : "keycap"} aria-hidden style={{ transform: `translateY(${keycap.y}px)`, height: keycap.h }} />}
        <AccountMenu
          name={username ?? "…"}
          current={route.view}
          aliases={aliasesOn}
          resend={resend}
          onGo={onGo}
          onReconnect={act.reconnect}
          onSignOut={act.signOut}
        />
        <Button variant="primary" block keys={["C"]} title="Shift+click (or Shift+C) to write in its own window" onClick={(e) => act.composeNew(e.shiftKey)}>
          Compose
        </Button>
        <div className="h-2 flex-none" />
        {sideItems.filter((it) => it.main || !moreFolded || it.on || it.promote).map((it) => (
          <button key={it.key} className={it.on ? "si on" : "si"} aria-current={it.on ? "page" : undefined} onClick={it.go}>
            {it.label}
            {!!it.n && <span className="n">{it.n}</span>}
          </button>
        ))}
        <button className="si more" aria-expanded={!moreFolded} onClick={() => setMoreFolded((f) => !f)}>
          <span className="mono d3 w-3">{moreFolded ? "▸" : "▾"}</span>
          {moreFolded ? "More" : "Less"}
        </button>
        {/* With one address its inbox is just Inbox, so the group only appears from two on. */}
        {addresses.length > 1 && <div className="side-label">Inboxes</div>}
        {addresses.length > 1 && addresses.map((a) => {
          const on = route.view === "mail" && route.addressId === a.id;
          const n = counts?.byAddress[a.id] ?? 0;
          return (
            <button key={a.id} className={`si ad ${on ? "on" : ""}`} title={a.address} onClick={() => act.go({ view: "mail", box: "inbox", addressId: a.id })}>
              <span className="trunc">{a.address}</span>
              {n > 0 && <span className="n">{n}</span>}
            </button>
          );
        })}
        {senderInboxes.length > 0 && <div className="side-label">Senders</div>}
        {senderInboxes.map((s, i) => (
          <button
            key={s.id}
            draggable
            className={route.view === "sender" && route.id === s.id ? "si on" : "si"}
            onClick={() => act.go({ view: "sender", id: s.id })}
            onDragStart={(e) => e.dataTransfer.setData("text/echomail-sender", String(i))}
            onDragOver={(e) => e.dataTransfer.types.includes("text/echomail-sender") && e.preventDefault()}
            onDrop={(e) => {
              const from = Number(e.dataTransfer.getData("text/echomail-sender"));
              if (!Number.isFinite(from) || from === i) return;
              const order = senderInboxes.map((x) => x.id);
              const [moved] = order.splice(from, 1);
              order.splice(i, 0, moved);
              act.reorderSenders(order);
            }}
            title="Drag to reorder"
          >
            <span className="trunc">{s.name}</span>
            {s.unread > 0 && <span className="n">{s.unread}</span>}
          </button>
        ))}
        {!!counts?.labels.length && <div className="side-label">Labels</div>}
        {counts?.labels.map((l) => (
          <button key={l} className="si" onClick={() => act.searchLabel(l)}>
            <span className="trunc">{l}</span>
          </button>
        ))}
        {!!(team?.inboxes.length || team?.invites.length) && <div className="side-label">Team</div>}
        {team?.inboxes.map((t) => {
          const on = route.view === "shared" && route.addressId === t.addressId;
          return (
            <button key={t.addressId} className={`si ad ${on ? "on" : ""}`} title={`${t.address} · ${t.role === "owner" ? "you own it" : `shared by ${t.owner}`}`} onClick={() => act.go({ view: "shared", addressId: t.addressId })}>
              <span className="trunc">{t.address}</span>
              {t.open > 0 && <span className="n">{t.mine ? `${t.mine}/${t.open}` : t.open}</span>}
            </button>
          );
        })}
        {!!team?.invites.length && (
          <button className="si" onClick={() => act.openSettings("Team")}>
            Invites
            <span className="n">{team.invites.length}</span>
          </button>
        )}
        <div className="side-gap" />
        <button className={route.view === "files" ? "si on" : "si"} onClick={() => act.go({ view: "files" })} onMouseEnter={FilesScreen.preload}>
          Files
        </button>
        <button className={route.view === "contacts" ? "si on" : "si"} onClick={() => act.go({ view: "contacts" })} onMouseEnter={ContactsScreen.preload}>
          Contacts
        </button>
        <button className={route.view === "cleanup" ? "si on" : "si"} onClick={() => act.go({ view: "cleanup" })} onMouseEnter={CleanupScreen.preload}>
          Cleanup
        </button>
        <button className={route.view === "broadcasts" || route.view === "lists" ? "si on" : "si"} onClick={() => act.go({ view: "broadcasts" })} onMouseEnter={BroadcastsScreen.preload}>
          Broadcasts
        </button>
        <span className="flex-1" />
      </nav>
  );
});

/** "Sending in 9s", counting down to the send, then "Sent". */
function SendCountdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.ceil((at - now) / 1000);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(50, at - Date.now() - (left - 1) * 1000));
    return () => clearTimeout(t);
  }, [at, left, now]);
  return <>{left > 0 ? `Sending in ${left}s` : "Sent"}</>;
}

/** The sentence on the echo line. The only part of the window that re-renders when something is said. */
function EchoLine({ idle }: { idle: ReactNode }) {
  const echo = useEcho();
  if (!echo) return <>{idle}</>;
  return (
    <span className="echo-say" key={echo.at}>
      {echo.text}
      {echo.undo && (
        <span className="d3">
          {" · "}
          <span className="k">Z</span> undo
        </span>
      )}
    </span>
  );
}

/** Isolated offline badge so `savedAt`/`kept` updates never re-render Shell.Window. */
function OfflineStatusBadge() {
  const offline = useOffline();
  const offlineStatus = useOfflineStatus();
  if (offline.online) return null;
  return (
    <span className="echo-mode offline" title={offline.reading ? "Reading what this computer kept. Changes sync when the connection is back." : "Turn on Offline reading in Settings to keep recent mail on this computer."}>
      Offline
      <span className="font-normal text-ink-soft">
        {offline.reading && offlineStatus.savedAt ? ` · mail saved ${shortTime(offlineStatus.savedAt)}` : offline.reading ? "" : " · offline reading is off"}
        {offline.outbox.length ? ` · ${offline.outbox.length} in the outbox` : ""}
      </span>
    </span>
  );
}

/**
 * The search field. It keeps what's typed to itself, so a keystroke re-renders only this; the window hears about
 * the query immediately (for 0 ms local matching; server requests debounce naturally). `current` mirrors the text
 * for the window's shortcuts; `seed` sets it from outside.
 */
function SearchBox({
  inputRef,
  current,
  seed,
  onSettled,
  onHasQuery,
  onLeave,
  onEnterList,
  meta,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  current: React.MutableRefObject<string>;
  seed: { q: string; n: number };
  onSettled: (q: string) => void;
  onHasQuery: (has: boolean) => void;
  onLeave: () => void;
  onEnterList: () => void;
  meta: ReactNode;
}) {
  const [query, setQuery] = useState(() => current.current);
  const seen = useRef(seed.n);
  useEffect(() => {
    if (seen.current === seed.n) return;
    seen.current = seed.n;
    setQuery(seed.q);
  }, [seed]);
  useEffect(() => {
    current.current = query;
    onHasQuery(!!query);
    // Immediate handoff for <1 ms memoized local search (useSearch debounces the Convex server request).
    onSettled(query.trim());
  }, [query, current, onHasQuery, onSettled]);
  return (
    <div className="ph h-[56px]">
      <span className="mono d3 text-[15px]">/</span>
      <input
        ref={inputRef}
        className="min-w-0 flex-1 border-0 bg-transparent text-[16px] font-semibold text-ink outline-none"
        value={query}
        placeholder="from:maya has:attachment launch"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.preventDefault(), query ? setQuery("") : onLeave());
          else if (e.key === "ArrowDown" || e.key === "Enter") (e.preventDefault(), (e.target as HTMLInputElement).blur(), onEnterList());
        }}
        aria-label="Search"
      />
      {meta}
    </div>
  );
}
