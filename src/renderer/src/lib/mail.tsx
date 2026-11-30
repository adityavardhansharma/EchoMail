import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSession } from "./session";

export type Box = "inbox" | "archive" | "trash" | "starred" | "sent";
export type Folder = "inbox" | "archive" | "trash";
export type ThreadRow = FunctionReturnType<typeof api.mail.listThreads>["page"][number];
export type ThreadId = Id<"threads">;

/** A sentence for the echo line, optionally with an undo. */
export type Echo = { text: ReactNode; undo?: () => void; at: number };

type MailApi = {
  token: string;
  echo: Echo | null;
  say(text: ReactNode, undo?: () => void): void;
  /** Runs `fn`, turning ConvexErrors into an echo instead of a crash. */
  attempt<T>(fn: () => Promise<T>): Promise<T | undefined>;
  move(ids: ThreadId[], folder: Folder, opts?: { from?: Folder; label?: string; mouse?: string }): Promise<void>;
  star(ids: ThreadId[], starred: boolean, mouse?: string): Promise<void>;
  setUnread(ids: ThreadId[], unread: boolean): Promise<void>;
};

const Ctx = createContext<MailApi | null>(null);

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

function knownRows(store: OptimisticLocalStore, ids: Set<string>): ThreadRow[] {
  const seen = new Map<string, ThreadRow>();
  for (const q of store.getAllQueries(api.mail.listThreads)) for (const r of q.value?.page ?? []) if (ids.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

const inBox = (r: ThreadRow, box: Box) => (box === "starred" ? r.starred && r.folder !== "trash" : box === "sent" ? r.folder !== "trash" : r.folder === box);

export function MailProvider({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const token = state.status === "signedIn" ? state.token : "";
  const [echo, setEcho] = useState<Echo | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((text: ReactNode, undo?: () => void) => {
    setEcho({ text, undo, at: Date.now() });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setEcho((e) => (e?.undo ? { ...e, undo: undefined } : null)), undo ? 12_000 : 6_000);
  }, []);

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
      const ok = await attempt(() => moveM({ sessionToken: token, threadIds: ids, folder }));
      if (ok === undefined) return;
      const label = opts.label ?? (folder === "archive" ? "Done" : folder === "trash" ? "Moved to trash" : "Back in the inbox");
      const n = ids.length > 1 ? ` · ${ids.length} threads` : "";
      const from = opts.from;
      say(
        <>
          {label}
          {n}
          {opts.mouse && <span className="d3"> · next time press {opts.mouse}</span>}
        </>,
        from ? () => void moveM({ sessionToken: token, threadIds: ids, folder: from }).then(() => say("Undone")) : undefined,
      );
    },
    [attempt, moveM, say, token],
  );

  const star = useCallback<MailApi["star"]>(
    async (ids, starred, mouse) => {
      await attempt(() => starM({ sessionToken: token, threadIds: ids, starred }));
      say(
        <>
          {starred ? "Starred" : "Unstarred"}
          {mouse && <span className="d3"> · next time press {mouse}</span>}
        </>,
      );
    },
    [attempt, starM, say, token],
  );

  const setUnread = useCallback<MailApi["setUnread"]>(
    async (ids, unread) => {
      await attempt(() => unreadM({ sessionToken: token, threadIds: ids, unread }));
    },
    [attempt, unreadM, token],
  );

  const value = useMemo(() => ({ token, echo, say, attempt, move, star, setUnread }), [token, echo, say, attempt, move, star, setUnread]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMail(): MailApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useMail outside MailProvider");
  return v;
}
