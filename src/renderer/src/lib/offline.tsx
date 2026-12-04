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
  /** When the snapshot was last written (0 = nothing kept). */
  savedAt: number;
  /** Threads in the snapshot. */
  kept: number;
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

export function OfflineProvider({ children }: { children: ReactNode }) {
  const convex = useConvex();
  const [connected, setConnected] = useState(true);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [since, setSince] = useState<number | null>(null);
  const [reading, setReadingState] = useState(readSetting);
  const snap = useRef<Snapshot>(empty());
  const [savedAt, setSavedAt] = useState(0);
  const [kept, setKept] = useState(0);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loaded = useRef(false);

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
  useEffect(() => {
    void window.echo.offline.read().then((raw) => {
      loaded.current = true;
      if (!raw) return;
      try {
        const s = JSON.parse(raw) as Snapshot;
        if (s.v !== 1) return;
        snap.current = readSetting() ? s : { ...empty(), outbox: s.outbox ?? [] };
        setSavedAt(readSetting() ? s.savedAt : 0);
        setKept(Object.keys(snap.current.threads).length);
        setOutbox(s.outbox ?? []);
      } catch {
        /* unreadable snapshot: start fresh */
      }
    });
  }, []);

  const persist = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!loaded.current) return;
      const s = reading ? trimSnapshot({ ...snap.current, savedAt: Date.now() }) : { ...empty(), outbox: snap.current.outbox };
      snap.current = s;
      void window.echo.offline.write(JSON.stringify(s)).then((ok) => {
        if (ok && reading) setSavedAt(s.savedAt);
        setKept(Object.keys(s.threads).length);
      });
    }, SAVE_DELAY_MS);
  }, [reading]);

  const remember = useCallback(
    (key: string, value: unknown) => {
      if (!reading || !online || value === undefined) return;
      snap.current.values[key] = value;
      persist();
    },
    [reading, online, persist],
  );
  const rememberThread = useCallback(
    (id: string, at: number, value: unknown) => {
      if (!reading || !online || !value) return;
      snap.current.threads[id] = { at, value };
      persist();
    },
    [reading, online, persist],
  );
  const recall = useCallback(<T,>(key: string) => (reading ? (snap.current.values[key] as T | undefined) : undefined), [reading]);
  const recallThread = useCallback(<T,>(id: string) => (reading ? (snap.current.threads[id]?.value as T | undefined) : undefined), [reading]);
  const hasThread = useCallback((id: string) => !!snap.current.threads[id], []);

  const queue = useCallback(
    (item: OutboxItem) => {
      snap.current.outbox = [...snap.current.outbox.filter((x) => x.draftId !== item.draftId), item];
      setOutbox(snap.current.outbox);
      persist();
    },
    [persist],
  );
  const unqueue = useCallback(
    (draftId: string) => {
      snap.current.outbox = snap.current.outbox.filter((x) => x.draftId !== draftId);
      setOutbox(snap.current.outbox);
      persist();
    },
    [persist],
  );
  const clear = useCallback(async () => {
    snap.current = { ...empty(), outbox: snap.current.outbox };
    setSavedAt(0);
    setKept(0);
    await window.echo.offline.write(JSON.stringify(snap.current));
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
    () => ({ online, since, reading, setReading, savedAt, kept, remember, recall, rememberThread, recallThread, hasThread, outbox, queue, unqueue, clear }),
    [online, since, reading, setReading, savedAt, kept, remember, recall, rememberThread, recallThread, hasThread, outbox, queue, unqueue, clear],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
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
