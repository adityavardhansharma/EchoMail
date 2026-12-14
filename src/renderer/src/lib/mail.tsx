import { createContext, lazy, useCallback, useContext, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { SyncRow } from "../../../../convex/lib/threadRow";
import { threadStore } from "./syncStore";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSession } from "./session";

export type Box = "inbox" | "later" | "aside" | "snoozed" | "screener" | "spam" | "archive" | "trash" | "starred" | "sent";
export type Folder = "inbox" | "later" | "aside" | "snoozed" | "screener" | "spam" | "archive" | "trash";
export type Kind = "person" | "newsletter" | "record" | "update";
export type ThreadRow = FunctionReturnType<typeof api.mail.listThreads>["page"][number];
export type ThreadId = Id<"threads">;

/** A sentence for the echo line, optionally with an undo. */
export type Echo = { text: ReactNode; undo?: () => void; at: number };

type MailApi = {
  token: string;
  /** `undoMs` is how long Undo stays (default 12 s); the sentence clears a few seconds after. */
  say(text: ReactNode, undo?: () => void, undoMs?: number): void;
  /** Runs `fn`, turning ConvexErrors into an echo instead of a crash. */
  attempt<T>(fn: () => Promise<T>): Promise<T | undefined>;
  move(ids: ThreadId[], folder: Folder, opts?: { from?: Folder; label?: string; mouse?: string }): Promise<void>;
  star(ids: ThreadId[], starred: boolean, mouse?: string): Promise<void>;
  setUnread(ids: ThreadId[], unread: boolean): Promise<void>;
  snooze(ids: ThreadId[], until: number, from: Folder, label: string): Promise<void>;
  setKind(ids: ThreadId[], kind: Kind, forSender: boolean): Promise<void>;
  labels(ids: ThreadId[], add: string[], remove: string[]): Promise<void>;
  spam(ids: ThreadId[], spam: boolean): Promise<void>;
  /** Shortcut coach: when on, mouse actions mention their key. */
  coach: boolean;
  setCoach(on: boolean): void;
  /** Runs the undo of the sentence on the echo line, if it still has one (Z). */
  undoLast(): void;
};

export const FOLDER_WORD: Record<Folder, string> = {
  inbox: "Back in the inbox",
  later: "Reply later",
  aside: "Set aside",
  snoozed: "Snoozed",
  screener: "Back to the Screener",
  spam: "Marked as spam",
  archive: "Done",
  trash: "Moved to trash",
};

// Two contexts: the actions are stable (they change only with the session or the coach setting), while the echo
// changes on every say(). Only the echo line reads the second, so a sentence doesn't re-render every useMail() caller.
const Ctx = createContext<MailApi | null>(null);
const EchoCtx = createContext<Echo | null>(null);

export function errorText(e: unknown): string {
  if (e instanceof ConvexError) {
    const d = e.data as { message?: string } | string;
    return typeof d === "string" ? d : (d.message ?? "Something went wrong.");
  }
  return e instanceof Error ? e.message.replace(/^\[CONVEX[^\]]*\]\s*/, "").replace(/^Uncaught (ConvexError|Error):\s*/, "").split("\n")[0] : "Something went wrong.";
}

/** Edits every loaded page of the thread lists, the open thread and the sidebar counts in place. */
function patchLists(store: OptimisticLocalStore, ids: Set<string>, edit: (r: ThreadRow, box: Box) => ThreadRow | null) {
  for (const q of store.getAllQueries(api.mail.listThreads)) {
    if (!q.value) continue;
    const page = q.value.page.flatMap((r) => {
      if (!ids.has(r.id)) return [r];
      const next = edit(r, q.args.box as Box);
      return next ? [next] : [];
    });
    store.setQuery(api.mail.listThreads, q.args, { ...q.value, page });
  }
  for (const q of store.getAllQueries(api.mail.thread)) {
    if (!q.value || !ids.has(q.value.id)) continue;
    const { messages, ...rest } = q.value;
    const next = edit(rest, rest.folder);
    if (next) store.setQuery(api.mail.thread, q.args, { ...q.value, ...next, messages });
  }
  for (const q of store.getAllQueries(api.mail.threadMeta)) {
    if (!q.value || !ids.has(q.value.id)) continue;
    const { messages, ...rest } = q.value;
    const next = edit(rest, rest.folder);
    if (next) store.setQuery(api.mail.threadMeta, q.args, { ...q.value, ...next, messages });
  }
}

function bumpCounts(store: OptimisticLocalStore, rows: { unread: boolean; folder: string; addressId: string | null }[], delta: -1 | 1) {
  for (const q of store.getAllQueries(api.mail.counts)) {
    if (!q.value) continue;
    const byAddress = { ...q.value.byAddress };
    let inbox = q.value.inbox;
    for (const r of rows) {
      if (!r.unread || r.folder !== "inbox") continue;
      inbox += delta;
      if (r.addressId) byAddress[r.addressId] = Math.max(0, (byAddress[r.addressId] ?? 0) + delta);
    }
    store.setQuery(api.mail.counts, q.args, { ...q.value, inbox: Math.max(0, inbox), byAddress });
  }
}

/** The rows being changed, as the client has them: the thread store first, then any list query still held. */
function knownRows(store: OptimisticLocalStore, ids: Set<string>): ThreadRow[] {
  const seen = new Map<string, ThreadRow>();
  for (const q of store.getAllQueries(api.mail.listThreads)) for (const r of q.value?.page ?? []) if (ids.has(r.id)) seen.set(r.id, r);
  for (const id of ids) {
    const r = threadStore.get(id);
    if (r) seen.set(id, r);
  }
  return [...seen.values()];
}

const inBox = (r: ThreadRow, box: Box) => (box === "starred" ? r.starred && r.folder !== "trash" : box === "sent" ? r.folder !== "trash" : r.folder === box);

/** Removes rows that no longer belong in a list, and patches the rest. */
function relocate(store: OptimisticLocalStore, ids: ThreadId[], patch: Partial<ThreadRow>) {
  const set = new Set<string>(ids);
  if (patch.folder && patch.folder !== "inbox") bumpCounts(store, knownRows(store, set), -1);
  patchLists(store, set, (r, box) => {
    const next = { ...r, ...patch };
    return inBox(next, box) ? next : null;
  });
}

export function MailProvider({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const token = state.status === "signedIn" ? state.token : "";
  const [echo, setEcho] = useState<Echo | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [coach, setCoach] = useState(true);
  // What Z undoes: the echo's undo while it still shows one.
  const undoRef = useRef<(() => void) | undefined>(undefined);

  const say = useCallback((text: ReactNode, undo?: () => void, undoMs?: number) => {
    undoRef.current = undo;
    const at = Date.now();
    setEcho({ text, undo, at });
    if (timer.current) clearTimeout(timer.current);
    const clear = () => setEcho((e) => (e?.at === at ? null : e));
    if (!undo) {
      timer.current = setTimeout(clear, 6_000);
      return;
    }
    // Undo goes first; the sentence stays a moment longer without it, then clears.
    timer.current = setTimeout(() => {
      undoRef.current = undefined;
      setEcho((e) => (e?.at === at ? { ...e, undo: undefined } : e));
      timer.current = setTimeout(clear, 4_000);
    }, undoMs ?? 12_000);
  }, []);
  const undoLast = useCallback(() => undoRef.current?.(), []);

  const attempt = useCallback(
    async <T,>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (e) {
        say(errorText(e));
        return undefined;
      }
    },
    [say],
  );

  /** Changes the rows in the thread store at once, and puts them back if the server says no. */
  const local = useCallback(
    async (ids: readonly string[], edit: (r: SyncRow) => SyncRow | null, run: () => Promise<unknown>) => {
      // The mutation first: its optimistic update (sidebar counts) runs synchronously and must see the rows as
      // they were. Then the rows change here.
      const done = run();
      threadStore.optimistic(ids, edit);
      try {
        await done;
      } catch (e) {
        threadStore.revert(ids);
        say(errorText(e));
      }
    },
    [say],
  );

  const moveM = useMutation(api.mail.move).withOptimisticUpdate((store, a) => {
    const ids = new Set<string>(a.threadIds);
    bumpCounts(store, knownRows(store, ids), -1);
    patchLists(store, ids, (r, box) => {
      const next = { ...r, folder: a.folder };
      return inBox(next, box) ? next : null;
    });
  });
  const starM = useMutation(api.mail.star).withOptimisticUpdate((store, a) => {
    patchLists(store, new Set(a.threadIds), (r, box) => {
      const next = { ...r, starred: a.starred };
      return inBox(next, box) ? next : null;
    });
  });
  const unreadM = useMutation(api.mail.setUnread).withOptimisticUpdate((store, a) => {
    const ids = new Set<string>(a.threadIds);
    const rows = knownRows(store, ids).filter((r) => r.unread !== a.unread);
    bumpCounts(store, rows.map((r) => ({ ...r, unread: true })), a.unread ? 1 : -1);
    patchLists(store, ids, (r) => ({ ...r, unread: a.unread }));
  });

  const move = useCallback<MailApi["move"]>(
    async (ids, folder, opts = {}) => {
      if (!ids.length) return;
      const label = opts.label ?? FOLDER_WORD[folder];
      const n = ids.length > 1 ? ` · ${ids.length} threads` : "";
      const from = opts.from;
      // The optimistic update already moved the rows, so the echo says so at once; a failure replaces it with the error.
      say(
        <>
          {label}
          {n}
          {opts.mouse && coach && <span className="d3"> · next time press {opts.mouse}</span>}
        </>,
        from ? () => void local(ids, (r) => ({ ...r, folder: from }), () => moveM({ sessionToken: token, threadIds: ids, folder: from })).then(() => say("Undone")) : undefined,
      );
      await local(ids, (r) => ({ ...r, folder }), () => moveM({ sessionToken: token, threadIds: ids, folder }));
    },
    [local, moveM, say, token, coach],
  );

  const star = useCallback<MailApi["star"]>(
    async (ids, starred, mouse) => {
      say(
        <>
          {starred ? "Starred" : "Unstarred"}
          {mouse && coach && <span className="d3"> · next time press {mouse}</span>}
        </>,
      );
      await local(ids, (r) => ({ ...r, starred }), () => starM({ sessionToken: token, threadIds: ids, starred }));
    },
    [local, starM, say, token, coach],
  );

  const setUnread = useCallback<MailApi["setUnread"]>(
    async (ids, unread) => {
      await local(ids, (r) => ({ ...r, unread }), () => unreadM({ sessionToken: token, threadIds: ids, unread }));
    },
    [local, unreadM, token],
  );

  const snoozeM = useMutation(api.mail.snooze).withOptimisticUpdate((store, a) => relocate(store, a.threadIds, { folder: "snoozed", snoozedUntil: a.until }));
  const kindM = useMutation(api.mail.setKind).withOptimisticUpdate((store, a) => patchLists(store, new Set(a.threadIds), (r) => ({ ...r, kind: a.kind })));
  // Mirrors the server: drop removed labels (any case), then append new ones not already there.
  const labelsM = useMutation(api.mail.setLabels).withOptimisticUpdate((store, a) => {
    const add = (a.add ?? []).map((l) => l.trim().slice(0, 40)).filter(Boolean);
    const remove = new Set((a.remove ?? []).map((l) => l.toLowerCase()));
    patchLists(store, new Set(a.threadIds), (r) => {
      const next = (r.labels ?? []).filter((l) => !remove.has(l.toLowerCase()));
      for (const l of add) if (!next.some((x) => x.toLowerCase() === l.toLowerCase())) next.push(l);
      return { ...r, labels: next };
    });
  });
  const spamM = useMutation(api.mail.markSpam).withOptimisticUpdate((store, a) => relocate(store, a.threadIds, { folder: a.spam ? "spam" : "inbox" }));

  const snooze = useCallback<MailApi["snooze"]>(
    async (ids, until, from, label) => {
      // Said before the round trip (the optimistic update already moved it); a failure replaces it with the error.
      say(`Snoozed until ${label}`, () => void moveM({ sessionToken: token, threadIds: ids, folder: from }).then(() => say("Undone")));
      await local(ids, (r) => ({ ...r, folder: "snoozed", snoozedUntil: until }), () => snoozeM({ sessionToken: token, threadIds: ids, until }));
    },
    [local, moveM, say, snoozeM, token],
  );
  const setKind = useCallback<MailApi["setKind"]>(
    async (ids, kind, forSender) => {
      const word = { person: "People", newsletter: "Newsletters", record: "Records", update: "Updates" }[kind];
      say(forSender ? `Moved to ${word}, and so will future mail from this sender` : `Moved to ${word}`);
      await local(ids, (r) => ({ ...r, kind }), () => kindM({ sessionToken: token, threadIds: ids, kind, forSender }));
    },
    [local, kindM, say, token],
  );
  const labels = useCallback<MailApi["labels"]>(
    async (ids, add, remove) => {
      if (add.length) say(`Labelled ${add.join(", ")}`);
      const drop = new Set(remove.map((l) => l.toLowerCase()));
      const adds = add.map((l) => l.trim().slice(0, 40)).filter(Boolean);
      await local(
        ids,
        (r) => {
          const next = r.labels.filter((l) => !drop.has(l.toLowerCase()));
          for (const l of adds) if (!next.some((x) => x.toLowerCase() === l.toLowerCase())) next.push(l);
          return { ...r, labels: next };
        },
        () => labelsM({ sessionToken: token, threadIds: ids, add, remove }),
      );
    },
    [local, labelsM, say, token],
  );
  const spam = useCallback<MailApi["spam"]>(
    async (ids, isSpam) => {
      say(isSpam ? "Marked as spam. Future mail from this sender goes to Spam" : "Not spam. This sender is allowed from now on");
      await local(ids, (r) => ({ ...r, folder: isSpam ? "spam" : "inbox" }), () => spamM({ sessionToken: token, threadIds: ids, spam: isSpam }));
    },
    [local, say, spamM, token],
  );

  const value = useMemo(
    () => ({ token, say, attempt, move, star, setUnread, snooze, setKind, labels, spam, coach, setCoach, undoLast }),
    [token, say, attempt, move, star, setUnread, snooze, setKind, labels, spam, coach, undoLast],
  );
  return (
    <Ctx.Provider value={value}>
      <EchoCtx.Provider value={echo}>{children}</EchoCtx.Provider>
    </Ctx.Provider>
  );
}

export function useMail(): MailApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useMail outside MailProvider");
  return v;
}

/** The sentence on the echo line. Only the echo line itself should read this: it changes on every say(). */
export function useEcho(): Echo | null {
  return useContext(EchoCtx);
}

// ---------- Code splitting ----------

export type LazyScreen<P> = ComponentType<P> & {
  /** Starts loading the chunk (idle time, hover, a "g" chord). Safe to call any number of times. */
  preload(): void;
};

/**
 * A screen loaded on first use. Once its chunk is in, it renders directly, without suspending (no blank frame).
 * Before that it suspends; callers put a Suspense with an empty fallback around it, so nothing new is drawn.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): LazyScreen<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const get = () =>
    (pending ??= load().then(
      (c) => (loaded = c),
      (e: unknown) => {
        pending = null; // try again next time
        throw e;
      },
    ));
  const Lazy = lazy(() => get().then((c) => ({ default: c }))) as unknown as ComponentType<P>;
  function Screen(props: P) {
    // Decided once per mount, so a screen that mounted while loading never swaps component type (and state) later.
    const [Ready] = useState(() => loaded);
    const C = Ready ?? Lazy;
    return <C {...props} />;
  }
  return Object.assign(Screen, { preload: () => void get().catch(() => undefined) });
}
