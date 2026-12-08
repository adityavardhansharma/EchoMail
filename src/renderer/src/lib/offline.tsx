// Offline: knowing when the connection is gone, showing recent mail from an encrypted snapshot (a per-device setting,
// off by default), and an outbox that sends drafts once the connection is back instead of hanging on "Sending…".
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConvex } from "convex/react";

/** How long a dropped connection lasts before we call it offline (reconnects under this are invisible). */
const GRACE_MS = 3000;
const SETTING_KEY = "echomail.offlineReading";
const SAVE_DELAY_MS = 2000;
/** Threads kept for reading offline, newest first, and only from the last 30 days. */
export const KEEP_THREADS = 150;
export const KEEP_DAYS = 30;
const MAX_HTML = 200_000;

export type OutboxItem = { draftId: string; to: string; subject: string; at: number };
type Snapshot = { v: 1; savedAt: number; values: Record<string, unknown>; threads: Record<string, { at: number; value: unknown }>; outbox: OutboxItem[] };
const empty = (): Snapshot => ({ v: 1, savedAt: 0, values: {}, threads: {}, outbox: [] });

type OfflineApi = {
  online: boolean;
  /** When the connection dropped, while offline. */
  since: number | null;
  /** Per-device setting: keep recent mail on this computer for reading offline. */
  reading: boolean;
  setReading(on: boolean): Promise<void>;
  remember(key: string, value: unknown): void;
  recall<T>(key: string): T | undefined;
  rememberThread(id: string, lastMessageAt: number, value: unknown): void;
  recallThread<T>(id: string): T | undefined;
  hasThread(id: string): boolean;
  outbox: OutboxItem[];
  queue(item: OutboxItem): void;
  unqueue(draftId: string): void;
  clear(): Promise<void>;
};

const Ctx = createContext<OfflineApi | null>(null);

function readSetting(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) === "on";
  } catch {
    return false;
  }
}

/** Keeps the newest threads from the last KEEP_DAYS days, and trims very large bodies. Pure, for tests. */
export function trimSnapshot(s: Snapshot, now = Date.now()): Snapshot {
  const cutoff = now - KEEP_DAYS * 86_400_000;
  const threads = Object.entries(s.threads)
    .filter(([, t]) => t.at >= cutoff)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, KEEP_THREADS)
    .map(([id, t]) => {
      const v = t.value as { messages?: { html?: string | null }[] } | null;
      if (v?.messages?.some((m) => (m.html?.length ?? 0) > MAX_HTML))
        return [id, { ...t, value: { ...v, messages: v.messages.map((m) => ((m.html?.length ?? 0) > MAX_HTML ? { ...m, html: null } : m)) } }] as const;
      return [id, t] as const;
    });
  return { ...s, threads: Object.fromEntries(threads) };
}

/** Keys and namespaces in the native helper's encrypted store. */
const NS = { values: "offline.values", threads: "offline.threads", bodies: "offline.bodies", outbox: "offline.outbox" } as const;
const kvKey = (k: string) => k.replace(/[^A-Za-z0-9._:-]/g, (c) => `-${c.charCodeAt(0).toString(16)}`).slice(0, 200);

/**
 * Where kept mail lives. With the native helper: one encrypted entry per item, written only when it changed.
 * Without it: the single encrypted snapshot of older versions.
 */
type Store = {
  /** What was kept. Without `mail`, only the outbox (offline reading is off: the rest would be thrown away). */
  load(mail: boolean): Promise<Snapshot>;
  value(key: string, v: unknown): void;
  thread(id: string, at: number, v: unknown): void;
  dropThread(id: string): void;
  outbox(list: OutboxItem[]): void;
  clearMail(): Promise<void>;
};

function hashStr(s: string): string {
  // Compact 64-bit FNV-1a (two 32-bit lanes + length) so `written` doesn't pin megabytes of full JSON strings in RAM.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${s.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function kvStore(): Store {
  const kv = window.echo.offline.kv;
  const written = new Map<string, string>(); // compact hashes of what's on disk, so equal values aren't rewritten
  const pending = new Map<string, { ns: string; key: string; json: string }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const batch = [...pending.values()];
    pending.clear();
    for (const w of batch) void kv.put(w.ns, w.key, w.json);
  };
  const put = (ns: string, key: string, v: unknown) => {
    const json = JSON.stringify(v);
    const sig = hashStr(json);
    const id = `${ns}/${key}`;
    if (written.get(id) === sig) return;
    written.set(id, sig);
    pending.set(id, { ns, key, json });
    timer ??= setTimeout(flush, SAVE_DELAY_MS);
  };
  return {
    async load(mail) {
      const snap = empty();
      if (!mail) {
        const outbox = await kv.get(NS.outbox, "list");
        if (outbox) snap.outbox = JSON.parse(outbox) as OutboxItem[];
        return snap;
      }
      // Each namespace in one round trip (was a list, then one get per entry).
      const [values, threads, outbox] = await Promise.all([kv.load(NS.values), kv.load(NS.threads), kv.get(NS.outbox, "list")]);
      for (const e of values) (written.set(`${NS.values}/${e.key}`, hashStr(e.value)), (snap.values[e.key] = JSON.parse(e.value)));
      for (const e of threads) (written.set(`${NS.threads}/${e.key}`, hashStr(e.value)), (snap.threads[e.key] = JSON.parse(e.value) as { at: number; value: unknown }));
      if (outbox) snap.outbox = JSON.parse(outbox) as OutboxItem[];
      snap.savedAt = Math.max(0, ...threads.map((t) => t.mtime));
      return snap;
    },
    value: (key, v) => put(NS.values, kvKey(key), v),
    thread: (id, at, v) => put(NS.threads, kvKey(id), { at, value: v }),
    dropThread(id) {
      written.delete(`${NS.threads}/${kvKey(id)}`);
      pending.delete(`${NS.threads}/${kvKey(id)}`);
      void kv.del(NS.threads, kvKey(id));
    },
    outbox: (list) => put(NS.outbox, "list", list),
    async clearMail() {
      for (const k of [...written.keys()]) if (!k.startsWith(`${NS.outbox}/`)) written.delete(k);
      for (const k of [...pending.keys()]) if (!k.startsWith(`${NS.outbox}/`)) pending.delete(k);
      await Promise.all([kv.clear(NS.values), kv.clear(NS.threads), kv.clear(NS.bodies)]);
    },
  };
}

function snapshotStore(get: () => Snapshot, reading: () => boolean): Store {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = "";
  const persist = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const s = reading() ? trimSnapshot({ ...get(), savedAt: Date.now() }) : { ...empty(), outbox: get().outbox };
      const json = JSON.stringify({ ...s, savedAt: 0 });
      if (json === last) return; // nothing changed since the last write
      last = json;
      void window.echo.offline.write(JSON.stringify(s));
    }, SAVE_DELAY_MS);
  };
  return {
    async load() {
      const raw = await window.echo.offline.read();
      if (!raw) return empty();
      const s = JSON.parse(raw) as Snapshot;
      return s.v === 1 ? s : empty();
    },
    value: persist,
    thread: persist,
    dropThread: persist,
    outbox: persist,
    async clearMail() {
      await window.echo.offline.write(JSON.stringify({ ...empty(), outbox: get().outbox }));
    },
  };
}

/** Bodies kept for offline reading (strictly bounded LRU so disk never grows unboundedly). */
const MAX_OFFLINE_BODIES = 300;
const offlineBodyOrder: string[] = [];

export const offlineBodies = {
  get: async (messageId: string): Promise<{ text: string | null; html: string | null } | null> => {
    const raw = await window.echo.offline.kv.get(NS.bodies, kvKey(messageId)).catch(() => null);
    return raw ? (JSON.parse(raw) as { text: string | null; html: string | null }) : null;
  },
  put: (messageId: string, body: { text: string | null; html: string | null }) => {
    const k = kvKey(messageId);
    const idx = offlineBodyOrder.indexOf(k);
    if (idx >= 0) offlineBodyOrder.splice(idx, 1);
    offlineBodyOrder.push(k);
    while (offlineBodyOrder.length > MAX_OFFLINE_BODIES) {
      const oldest = offlineBodyOrder.shift()!;
      void window.echo.offline.kv.del(NS.bodies, oldest).catch(() => undefined);
    }
    const json = JSON.stringify(body);
    if (json.length > MAX_HTML) return;
    void window.echo.offline.kv.put(NS.bodies, k, json);
  },
};

type Status = { savedAt: number; kept: number };
const StatusCtx = createContext<Status>({ savedAt: 0, kept: 0 });

export function OfflineProvider({ children }: { children: ReactNode }) {
  const convex = useConvex();
  const [connected, setConnected] = useState(true);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [since, setSince] = useState<number | null>(null);
  const [reading, setReadingState] = useState(readSetting);
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const snap = useRef<Snapshot>(empty());
  const [status, setStatus] = useState<Status>({ savedAt: 0, kept: 0 });
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const store = useRef<Store | null>(null);

  // Connection: the Convex socket, plus the OS's own idea of being online. Short blips don't count.
  useEffect(() => {
    let grace: ReturnType<typeof setTimeout> | null = null;
    const apply = (up: boolean) => {
      if (up) {
        if (grace) clearTimeout(grace);
        grace = null;
        setConnected(true);
      } else if (!grace) grace = setTimeout(() => setConnected(false), GRACE_MS);
    };
    const unsub = convex.subscribeToConnectionState((s) => apply(s.isWebSocketConnected));
    const on = () => setBrowserOnline(true);
    const off = () => setBrowserOnline(false);
    addEventListener("online", on);
    addEventListener("offline", off);
    return () => {
      unsub();
      if (grace) clearTimeout(grace);
      removeEventListener("online", on);
      removeEventListener("offline", off);
    };
  }, [convex]);
  const online = connected && browserOnline;
  useEffect(() => setSince(online ? null : Date.now()), [online]);

  // Load what was kept (the outbox always; mail only with the setting on).
  // When offline reading is off, skip waking the Go helper unless an outbox file actually exists.
  useEffect(() => {
    let alive = true;
    const run = async () => {
      const native = readingRef.current ? await window.echo.offline.kv.available().catch(() => false) : false;
      const s: Store = native ? kvStore() : snapshotStore(() => snap.current, () => readingRef.current);
      try {
        const loaded = await s.load(readingRef.current);
        if (!alive) return;
        snap.current = readingRef.current ? loaded : { ...empty(), outbox: loaded.outbox ?? [] };
        setStatus({ savedAt: readingRef.current ? loaded.savedAt : 0, kept: Object.keys(snap.current.threads).length });
        setOutbox(loaded.outbox ?? []);
      } catch {
        /* unreadable: start fresh */
      }
      store.current = s;
    };
    // With offline reading on, kept mail may be what the first frames show: load it now. Otherwise only the outbox
    // is waiting, and it can wait until the inbox is on screen.
    if (readingRef.current) {
      void run();
      return () => {
        alive = false;
      };
    }
    const idle = requestIdleCallback(() => void run(), { timeout: 2000 });
    return () => {
      alive = false;
      cancelIdleCallback(idle);
    };
  }, []);

  /** Keeps the kept threads within KEEP_THREADS / KEEP_DAYS, dropping the oldest. */
  const trim = useCallback(() => {
    const before = snap.current.threads;
    const after = trimSnapshot(snap.current).threads;
    for (const id of Object.keys(before)) if (!(id in after)) store.current?.dropThread(id);
    snap.current.threads = after;
  }, []);

  const remember = useCallback(
    (key: string, value: unknown) => {
      if (!reading || !online || value === undefined || !store.current) return;
      if (snap.current.values[key] === value) return; // same object as last time: nothing new
      snap.current.values[key] = value;
      store.current.value(key, value);
    },
    [reading, online],
  );
  const rememberThread = useCallback(
    (id: string, at: number, value: unknown) => {
      if (!reading || !online || !value || !store.current) return;
      if (snap.current.threads[id]?.value === value) return;
      const isNew = !(id in snap.current.threads);
      snap.current.threads[id] = { at, value };
      store.current.thread(id, at, value);
      if (isNew) {
        trim();
        setStatus({ savedAt: Date.now(), kept: Object.keys(snap.current.threads).length });
      }
    },
    [reading, online, trim],
  );
  const recall = useCallback(<T,>(key: string) => (reading ? (snap.current.values[key] as T | undefined) : undefined), [reading]);
  const recallThread = useCallback(<T,>(id: string) => (reading ? (snap.current.threads[id]?.value as T | undefined) : undefined), [reading]);
  const hasThread = useCallback((id: string) => !!snap.current.threads[id], []);

  const queue = useCallback((item: OutboxItem) => {
    snap.current.outbox = [...snap.current.outbox.filter((x) => x.draftId !== item.draftId), item];
    setOutbox(snap.current.outbox);
    store.current?.outbox(snap.current.outbox);
  }, []);
  const unqueue = useCallback((draftId: string) => {
    snap.current.outbox = snap.current.outbox.filter((x) => x.draftId !== draftId);
    setOutbox(snap.current.outbox);
    store.current?.outbox(snap.current.outbox);
  }, []);
  const clear = useCallback(async () => {
    snap.current = { ...empty(), outbox: snap.current.outbox };
    setStatus({ savedAt: 0, kept: 0 });
    await store.current?.clearMail();
  }, []);
  const setReading = useCallback(
    async (on: boolean) => {
      try {
        localStorage.setItem(SETTING_KEY, on ? "on" : "off");
      } catch {
        /* the setting then lasts until restart */
      }
      setReadingState(on);
      // Turning it off deletes what was kept, right away.
      if (!on) await clear();
    },
    [clear],
  );

  const value = useMemo(
    () => ({ online, since, reading, setReading, remember, recall, rememberThread, recallThread, hasThread, outbox, queue, unqueue, clear }),
    [online, since, reading, setReading, remember, recall, rememberThread, recallThread, hasThread, outbox, queue, unqueue, clear],
  );
  return (
    <Ctx.Provider value={value}>
      <StatusCtx.Provider value={status}>{children}</StatusCtx.Provider>
    </Ctx.Provider>
  );
}

/** How much is kept and when it was last saved; only the settings screen needs this. */
export function useOfflineStatus(): Status {
  return useContext(StatusCtx);
}

export function useOffline(): OfflineApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useOffline outside OfflineProvider");
  return v;
}

/** A live value while online (and remembered when offline reading is on); the remembered one while offline. */
export function useCached<T>(key: string, live: T | undefined): T | undefined {
  const { online, remember, recall } = useOffline();
  useEffect(() => {
    if (live !== undefined) remember(key, live);
  }, [key, live, remember]);
  return live !== undefined ? live : online ? undefined : recall<T>(key);
}
