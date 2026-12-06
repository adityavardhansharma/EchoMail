// Delta sync for the thread list.
//
// The client keeps the newest threads in memory (src/renderer/src/lib/syncStore.tsx). It loads them once, with
// `snapshot` pages, and then subscribes to `changes` after the last sequence number it has. That subscription reads
// only the new range of syncLog, so a new email costs the client one small row instead of re-sending every list,
// counts and sidebar query that it touched.
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internalMutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { maybeUser } from "./lib/auth";
import { syncRow, type SyncRow } from "./lib/threadRow";

/** Changes handed out per update. A client that's further behind than this pages through them. */
const CHANGES_MAX = 500;
/** How long the log is kept. A client away for longer reloads its snapshot. */
export const LOG_DAYS = 14;

export type Change = { seq: number; id: string; row: SyncRow | null };

/** Everything after `after`, oldest first. `reset`: the log no longer reaches back that far; reload the snapshot. */
export const changes = query({
  args: { sessionToken: v.string(), after: v.number() },
  handler: async (ctx, a): Promise<{ head: number; changes: Change[]; more: boolean; reset: boolean } | null> => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const rows = await ctx.db
      .query("syncLog")
      .withIndex("by_user_seq", (i) => i.eq("userId", userId).gt("seq", a.after))
      .take(CHANGES_MAX + 1);
    // The first row after `after` must be after+1, or something in between (or everything since) was pruned.
    if (!rows.length || rows[0].seq !== a.after + 1) {
      const floor = (await ctx.db.query("syncHeads").withIndex("by_user", (i) => i.eq("userId", userId)).unique())?.floor ?? 1;
      if (a.after + 1 < floor) return { head: a.after, changes: [], more: false, reset: true };
    }
    if (!rows.length) return { head: a.after, changes: [], more: false, reset: false };
    const page = rows.slice(0, CHANGES_MAX);
    // A batch often writes the same thread more than once (made, then patched): only its last state is sent.
    const last = new Map<string, number>();
    page.forEach((r, i) => last.set(r.threadId, i));
    return {
      head: page[page.length - 1].seq,
      changes: page.filter((r, i) => last.get(r.threadId) === i).map((r) => ({ seq: r.seq, id: r.threadId, row: r.row as SyncRow | null })),
      more: rows.length > CHANGES_MAX,
      reset: false,
    };
  },
});

/**
 * One page of the user's threads, newest first, with the sequence number they're current to. Called once (not
 * subscribed) to fill the client's store; `changes` after `head` brings it up to date.
 */
export const snapshot = query({
  args: { sessionToken: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return { head: 0, page: [] as SyncRow[], isDone: true, continueCursor: "" };
    const head = (await ctx.db.query("syncHeads").withIndex("by_user", (i) => i.eq("userId", userId)).unique())?.seq ?? 0;
    const res = await ctx.db
      .query("threads")
      .withIndex("by_user_date", (i) => i.eq("userId", userId))
      .order("desc")
      .paginate(a.paginationOpts);
    return { head, page: res.page.map(syncRow), isDone: res.isDone, continueCursor: res.continueCursor };
  },
});

/** Cron: drops log rows older than LOG_DAYS, a batch at a time, and moves each user's floor up. */
export const prune = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - LOG_DAYS * 86_400_000;
    const old = await ctx.db
      .query("syncLog")
      .withIndex("by_at", (i) => i.lt("at", cutoff))
      .take(1000);
    const floors = new Map<string, number>();
    for (const r of old) {
      await ctx.db.delete(r._id);
      floors.set(r.userId, Math.max(floors.get(r.userId) ?? 0, r.seq + 1));
    }
    for (const [userId, floor] of floors) {
      const h = await ctx.db
        .query("syncHeads")
        .withIndex("by_user", (i) => i.eq("userId", userId as never))
        .unique();
      if (h && h.floor < floor) await ctx.db.patch(h._id, { floor });
    }
    if (old.length === 1000) await ctx.scheduler.runAfter(0, internal.sync.prune, {});
  },
});
