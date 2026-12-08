// The client's thread store: the newest threads in memory, kept current by delta sync (convex/sync.ts).
//
// - Start: whichever comes first of the copy kept on disk (the native helper's encrypted store, newest 5,000
//   threads) and a first page from the server. With the disk copy the inbox draws before the network answers.
// - Then: one small subscription to the changes after the last sequence number seen. A new email is one row.
// - Lists for every folder, address and category are computed here, not subscribed one by one; older mail comes
//   in on demand, a page at a time, when a list scrolls past what's held.
// - Actions change rows here at once (an overlay), and the server's own change for that thread replaces it.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { SyncRow } from "../../../../convex/lib/threadRow";
import type { Box } from "./mail";
import { bootMark } from "./boot";

/** Bumped when the stored shape changes; an older copy on disk is ignored. */
const STORE_VERSION = 1;
/** Threads kept in the gzipped boot snapshot (~250 KB on disk). Older ones are fetched on demand. */
export const PERSIST_MAX = 1500;
/** Hard RAM ceiling for thread rows so scrolling Archive never grows memory unboundedly. */
const RAM_MAX = 2500;
/** Background cold-start top-up target (1 extra page behind FIRST_PAGE, not 5,000 rows). */
const BACKFILL_MAX = 600;
const FIRST_PAGE = 150;
const PAGE = 450;
/** An optimistic change the server never confirms (a failed or lost mutation) is dropped after this. */
const OVERLAY_MS = 20_000;

/** New mail seen in the change feed: a thread that came in, or got a newer unread message. */
export type Arrival = { threadId: string; from: { name?: string; address: string }; subject: string; date: number; folder: string };

type Persisted = { v: number; head: number; cursor: string | null; complete: boolean; rows: SyncRow[] };
type Overlay = { edit: (r: SyncRow) => SyncRow | null; at: number };

class ThreadStore {
  private rows = new Map<string, SyncRow>();
  private overlays = new Map<string, Overlay[]>();
  private listeners = new Set<() => void>();
  private arrivalListeners = new Set<(a: Arrival[]) => void>();
  /** Last sequence number applied. */
  head = 0;
  /** Where the next older page starts (snapshot continueCursor); null once everything is held. */
  cursor: string | null = null;
  /** Every thread is held (no older pages). */
  complete = false;
  /** Rows arrived from disk or server. */
  ready = false;
  version = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getVersion = () => this.version;
  /** New mail as the feed brings it (not what's loaded at start or paged in). */
  onArrivals = (fn: (a: Arrival[]) => void) => {
    this.arrivalListeners.add(fn);
    return () => {
      this.arrivalListeners.delete(fn);
    };
  };
  private emit() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Replaces everything (first load or a reset). */
  load(rows: SyncRow[], head: number, cursor: string | null, complete: boolean, from: "disk" | "server" = "server") {
    bootMark(from === "disk" ? "storeFromDisk" : "storeFromServer");
    this.rows = new Map(rows.map((r) => [r.id, r]));
    this.head = head;
    this.cursor = cursor;
    this.complete = complete;
    this.ready = true;
    this.emit();
  }

  /** Evicts oldest non-inbox rows if RAM exceeds RAM_MAX. */
  private trimRam() {
    if (this.rows.size <= RAM_MAX) return;
    const dropCandidates = [...this.rows.values()]
      .filter((r) => r.folder !== "inbox" && r.folder !== "later" && r.folder !== "aside" && r.folder !== "snoozed" && r.folder !== "screener")
      .sort((a, b) => a.lastMessageAt - b.lastMessageAt);
    let excess = this.rows.size - RAM_MAX;
    for (const r of dropCandidates) {
      if (excess <= 0) break;
      this.rows.delete(r.id);
      excess--;
    }
    if (excess > 0) this.complete = false;
  }

  /** Adds an older page (the threads were already held or are older than everything held). */
  addPage(rows: SyncRow[], cursor: string | null, complete: boolean) {
    for (const r of rows) if (!this.rows.has(r.id)) this.rows.set(r.id, r);
    this.cursor = cursor;
    this.complete = complete;
    this.trimRam();
    this.emit();
  }

  /**
   * Rows fetched for one list. Only ones not held are added: a held row is kept current by the feed, and a slow
   * answer must not put back an older state the feed has already replaced.
   */
  merge(rows: SyncRow[]) {
    let added = 0;
    for (const r of rows) if (!this.rows.has(r.id)) (this.rows.set(r.id, r), added++);
    if (added) {
      this.trimRam();
      this.emit();
    }
  }

  /** Applies server changes in order; each one settles any optimistic change waiting on that thread. */
  apply(changes: { seq: number; id: string; row: SyncRow | null }[], head: number) {
    const arrivals: Arrival[] = [];
    for (const c of changes) {
      if (c.seq <= this.head) continue;
      const before = this.rows.get(c.id);
      if (c.row?.unread && (!before || c.row.lastMessageAt > before.lastMessageAt)) {
        arrivals.push({ threadId: c.id, from: c.row.participants[0] ?? { address: "" }, subject: c.row.subject, date: c.row.lastMessageAt, folder: c.row.folder });
      }
      if (c.row) this.rows.set(c.id, c.row);
      else this.rows.delete(c.id);
      this.overlays.delete(c.id);
    }
    this.head = Math.max(this.head, head);
    if (changes.length) this.emit();
    if (arrivals.length) for (const fn of this.arrivalListeners) fn(arrivals);
  }

  optimistic(ids: readonly string[], edit: (r: SyncRow) => SyncRow | null) {
    const at = Date.now();
    for (const id of ids) this.overlays.set(id, [...(this.overlays.get(id) ?? []), { edit, at }]);
    this.emit();
  }

  /** Drops optimistic changes (the mutation failed): the rows show what the server has. */
  revert(ids: readonly string[]) {
    for (const id of ids) this.overlays.delete(id);
    this.emit();
  }

  /** A row as the user should see it: the server's, with any pending optimistic changes on top. */
  private view(r: SyncRow): SyncRow | null {
    const pending = this.overlays.get(r.id);
    if (!pending) return r;
    const now = Date.now();
    let out: SyncRow | null = r;
    for (const o of pending) if (out && now - o.at < OVERLAY_MS) out = o.edit(out);
    return out;
  }

  private allCache: { version: number; rows: SyncRow[] } | null = null;
  /** Every row as shown (overlays applied). Worked out once per change, however many lists read it. */
  all(): SyncRow[] {
    if (this.allCache?.version === this.version && !this.overlays.size) return this.allCache.rows;
    const out: SyncRow[] = [];
    for (const r of this.rows.values()) {
      const v = this.view(r);
      if (v) out.push(v);
    }
    this.allCache = { version: this.version, rows: out };
    return out;
  }

  get(id: string): SyncRow | undefined {
    const r = this.rows.get(id);
    return r ? (this.view(r) ?? undefined) : undefined;
  }

  /** The newest PERSIST_MAX rows, for the copy on disk. */
  persisted(): Persisted {
    const rows = [...this.rows.values()].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    const kept = rows.slice(0, PERSIST_MAX);
    const all = kept.length === rows.length;
    // Cut short: the next older page has to be fetched again, from the start of what wasn't kept.
    return { v: STORE_VERSION, head: this.head, cursor: all ? this.cursor : null, complete: all && this.complete, rows: kept };
  }

  /** The oldest thread held: lists can be trusted down to here. */
  oldest(): number {
    let min = Infinity;
    for (const r of this.rows.values()) if (r.lastMessageAt < min) min = r.lastMessageAt;
    return min;
  }

  /** Bumped by clear(): answers to requests made before it (another session's) are dropped. */
  generation = 0;

  clear() {
    this.generation++;
    this.rows.clear();
    this.overlays.clear();
    this.head = 0;
    this.cursor = null;
    this.complete = false;
    this.ready = false;
    this.emit();
  }
}

/** One store per window. */
export const threadStore = new ThreadStore();

// ---------- which rows a list shows ----------

export type ListArgs = { box: Box; addressId?: string; kinds?: string[]; label?: string };

/** The same rules as mail.listThreads on the server. */
export function inList(r: SyncRow, a: ListArgs): boolean {
  if (a.box === "starred") {
    if (!r.starred || r.folder === "trash") return false;
  } else if (a.box === "sent") {
    if (r.sentAt <= 0 || r.folder === "trash") return false;
  } else {
    if (r.folder !== a.box) return false;
    if (a.box === "inbox" && r.hidden) return false;
  }
  if (a.addressId && r.addressId !== a.addressId) return false;
  if (a.kinds && !a.kinds.includes(r.kind)) return false;
  if (a.label) {
    const want = a.label.toLowerCase();
    if (!r.labels.some((l) => l.toLowerCase() === want)) return false;
  }
  return true;
}

const sortKey = (a: ListArgs) => (a.box === "sent" ? (r: SyncRow) => r.sentAt : (r: SyncRow) => r.lastMessageAt);

// ---------- provider: start-up, the change feed, the copy on disk ----------

type SyncApi = { loadOlder(): Promise<void>; loadingOlder: boolean; token: string };
const Ctx = createContext<SyncApi | null>(null);

export function SyncProvider({ token, children }: { token: string; children: ReactNode }) {
  const convex = useConvex();
  const ready = useSyncExternalStore(threadStore.subscribe, () => threadStore.ready);
  const head = useSyncExternalStore(threadStore.subscribe, () => threadStore.head);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // Start: read the pre-warmed gzipped boot snapshot from Main first (<2 ms, no Go helper spawn, no wasted
  // Convex snapshot query on warm boot). Only hit api.sync.snapshot when no valid snapshot exists on disk.
  useEffect(() => {
    let alive = true;
    const gen = threadStore.generation;
    void (async () => {
      try {
        const raw = await window.echo?.boot?.read?.().catch(() => null);
        if (!alive || gen !== threadStore.generation) return;
        if (raw) {
          const s = JSON.parse(raw) as Persisted;
          if (s.v === STORE_VERSION && Array.isArray(s.rows) && s.rows.length > 0) {
            threadStore.load(s.rows, s.head, s.cursor, s.complete, "disk");
            return;
          }
        }
      } catch {
        /* corrupt snapshot: fall through to server */
      }
      try {
        const p = await convex.query(api.sync.snapshot, { sessionToken: token, paginationOpts: { numItems: FIRST_PAGE, cursor: null } });
        if (!alive || gen !== threadStore.generation) return;
        threadStore.load(p.page, p.head, p.isDone ? null : p.continueCursor, p.isDone, "server");
      } catch {
        /* offline on cold boot */
      }
    })();
    return () => {
      alive = false;
      // Signed out (or another account): nothing of this session's mail stays in memory, and nothing pending can
      // write it back to disk after sign-out wiped it.
      threadStore.clear();
      firstPages.clear();
    };
  }, [convex, token]);

  // Changes after the last one applied. Each answer moves `head`, which subscribes to the next range: the query
  // reads only rows past it, so it re-runs (and re-sends) only when something new arrives.
  const feed = useQuery(api.sync.changes, ready ? { sessionToken: token, after: head } : "skip");
  useEffect(() => {
    if (!feed) return;
    if (feed.reset) {
      // Away longer than the log is kept: start again from the server.
      threadStore.clear();
      const gen = threadStore.generation;
      void convex
        .query(api.sync.snapshot, { sessionToken: token, paginationOpts: { numItems: FIRST_PAGE, cursor: null } })
        .then((p) => gen === threadStore.generation && threadStore.load(p.page, p.head, p.isDone ? null : p.continueCursor, p.isDone));
      return;
    }
    threadStore.apply(feed.changes, feed.head);
  }, [feed, convex, token]);

  // The boot snapshot: written gzipped+encrypted in Main when idle (at most every 4s, never spawns Go helper).
  const version = useSyncExternalStore(threadStore.subscribe, threadStore.getVersion);
  const written = useRef(0);
  useEffect(() => {
    if (!ready || version === written.current) return;
    let idle = 0;
    const t = setTimeout(() => {
      idle = requestIdleCallback(
        () => {
          if (!threadStore.ready) return; // cleared meanwhile (signed out)
          written.current = threadStore.version;
          void window.echo?.boot?.write?.(JSON.stringify(threadStore.persisted())).catch(() => undefined);
        },
        { timeout: 10_000 },
      );
    }, 4000);
    return () => {
      clearTimeout(t);
      if (idle) cancelIdleCallback(idle);
    };
  }, [ready, version]);

  // Fill one compact page behind FIRST_PAGE (up to BACKFILL_MAX = 600) for fast local search & folder switches,
  // without hammering Convex for 5,000 rows eagerly on boot.
  useEffect(() => {
    if (!ready || threadStore.complete || !threadStore.cursor || threadStore.all().length >= BACKFILL_MAX) return;
    const idle = requestIdleCallback(() => void loadPage(convex, token, PAGE), { timeout: 3000 });
    return () => cancelIdleCallback(idle);
  }, [ready, version, convex, token]);

  const loadOlder = useCallback(async () => {
    if (threadStore.complete || loadingOlder) return;
    setLoadingOlder(true);
    try {
      await loadPage(convex, token, PAGE);
    } finally {
      setLoadingOlder(false);
    }
  }, [convex, token, loadingOlder]);

  const value = useMemo(() => ({ loadOlder, loadingOlder, token }), [loadOlder, loadingOlder, token]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

let paging: Promise<void> | null = null;
/** The next older page of threads (one at a time). */
function loadPage(convex: ReturnType<typeof useConvex>, token: string, n: number): Promise<void> {
  return (paging ??= (async () => {
    try {
      const cursor = threadStore.cursor;
      const gen = threadStore.generation;
      if (threadStore.complete) return;
      const p = await convex.query(api.sync.snapshot, { sessionToken: token, paginationOpts: { numItems: n, cursor } });
      if (gen === threadStore.generation) threadStore.addPage(p.page, p.isDone ? null : p.continueCursor, p.isDone);
    } finally {
      paging = null;
    }
  })());
}

/**
 * A thread list from the store, shaped like usePaginatedQuery's result so list code doesn't change: results,
 * status ("LoadingFirstPage" until the store has rows, "CanLoadMore" while older threads exist on the server), and
 * loadMore (fetches the next older page).
 */
/** Lists whose first page has been fetched directly this session (see useThreadList). */
const firstPages = new Map<string, Promise<void>>();
/** Fewer rows than this from the store, with older threads not yet held: fetch the list's own first page. */
const SPARSE = 40;

export function useThreadList(args: ListArgs | "skip") {
  const api_ = useContext(Ctx);
  const convex = useConvex();
  const version = useSyncExternalStore(threadStore.subscribe, threadStore.getVersion);
  const key = args === "skip" ? "skip" : JSON.stringify(args);
  const [fetching, setFetching] = useState(false);
  const results = useMemo(() => {
    if (args === "skip" || !threadStore.ready) return [] as SyncRow[];
    const by = sortKey(args);
    return threadStore
      .all()
      .filter((r) => inList(r, args))
      .sort((a, b) => by(b) - by(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
  // The store holds the newest threads across all folders. A list whose threads are mostly older (an archive, a
  // quiet label) would look short or empty from it alone, so its own first page is fetched once, as a plain
  // request, and merged in. Its later changes come through the feed like any other.
  const sparse = args !== "skip" && threadStore.ready && !threadStore.complete && results.length < SPARSE;
  useEffect(() => {
    if (!sparse || key === "skip" || !api_ || firstPages.has(key)) return;
    const a = args as ListArgs;
    const gen = threadStore.generation;
    setFetching(true);
    const p = convex
      .query(api.mail.listThreads, { sessionToken: api_.token, box: a.box, addressId: a.addressId as never, kinds: a.kinds as never, label: a.label, paginationOpts: { numItems: 200, cursor: null }, full: true })
      .then((res) => {
        if (gen === threadStore.generation) threadStore.merge(res.page as SyncRow[]);
      })
      .catch(() => {
        firstPages.delete(key); // try again next time the list is shown
      })
      .finally(() => setFetching(false));
    firstPages.set(key, p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sparse, key, api_, convex]);
  const status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted" =
    args === "skip" || !threadStore.ready || (fetching && results.length === 0) ? "LoadingFirstPage" : threadStore.complete ? "Exhausted" : api_?.loadingOlder ? "LoadingMore" : "CanLoadMore";
  // Same call shape as usePaginatedQuery's loadMore; the page size is the store's own.
  const loadMore = useCallback((_n?: number) => void api_?.loadOlder(), [api_]);
  return { results, status, loadMore, isLoading: status === "LoadingFirstPage" || status === "LoadingMore" };
}
