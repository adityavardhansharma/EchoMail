// Data jobs for the storage split (perf/foundations). Each step is a small mutation that schedules the next,
// so they stay under Convex's per-call limits and can be resumed. Start them once after deploying:
//   npx convex run migrations:start            (add --prod for production)
//   npx convex run migrations:status
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { draftContribution, emptyCounters, internalMutation, threadContribution, tidy, type Counters } from "./functions";
import { splitLegacyMessage } from "./lib/messages";

const THREAD_PAGE = 300; // thread docs are small
const DRAFT_PAGE = 40; // drafts carry their body (≤400 KB)
const MESSAGE_PAGE = 8; // legacy message docs can be ~700 KB each

export const start = internalMutation({
  args: { only: v.optional(v.union(v.literal("counters"), v.literal("bodies"))) },
  handler: async (ctx, a) => {
    if (a.only !== "bodies") await ctx.scheduler.runAfter(0, internal.migrations.countersBegin, {});
    if (a.only !== "counters") await ctx.scheduler.runAfter(0, internal.migrations.bodiesStep, { cursor: null, moved: 0 });
  },
});

export const status = internalQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("migrationState").collect(),
});

// ---------------- counters ----------------

async function job(ctx: { db: import("./_generated/server").MutationCtx["db"] }) {
  return ctx.db.query("migrationState").withIndex("by_name", (q) => q.eq("name", "counters")).unique();
}

export const countersBegin = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const existing = await job(ctx);
    const fresh = { name: "counters", phase: "clear", start: now, threadsUpTo: 0, draftsUpTo: 0, cursor: null, processed: 0, updatedAt: now };
    if (existing) await ctx.db.replace(existing._id, fresh);
    else await ctx.db.insert("migrationState", fresh);
    await ctx.scheduler.runAfter(0, internal.migrations.countersStep, {});
  },
});

async function countersFor(ctx: { db: import("./_generated/server").MutationCtx["db"] }, userId: Id<"users">, cache: Map<string, { id: Id<"userCounters">; c: Counters }>) {
  const hit = cache.get(userId);
  if (hit) return hit;
  const doc = await ctx.db.query("userCounters").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  let entry;
  if (doc) {
    const { _id, _creationTime, userId: _u, building: _b, ...c } = doc;
    entry = { id: _id, c };
  } else {
    const c = emptyCounters();
    entry = { id: await ctx.db.insert("userCounters", { userId, ...c, building: true }), c };
  }
  cache.set(userId, entry);
  return entry;
}

export const countersStep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const j = await job(ctx);
    if (!j || j.phase === "done") return;
    const now = Date.now();
    if (j.phase === "clear") {
      // Reset every counters doc to zero and mark it building, a page at a time.
      const res = await ctx.db.query("userCounters").paginate({ numItems: 200, cursor: j.cursor });
      for (const d of res.page) await ctx.db.patch(d._id, { ...emptyCounters(), building: true });
      await ctx.db.patch(j._id, res.isDone ? { phase: "threads", cursor: null, updatedAt: now } : { cursor: res.continueCursor, updatedAt: now });
    } else if (j.phase === "threads" || j.phase === "drafts") {
      const table = j.phase;
      const res = await ctx.db.query(table).order("asc").paginate({ numItems: table === "threads" ? THREAD_PAGE : DRAFT_PAGE, cursor: j.cursor });
      const cache = new Map<string, { id: Id<"userCounters">; c: Counters }>();
      let last = table === "threads" ? j.threadsUpTo : j.draftsUpTo;
      let reachedNew = false;
      for (const row of res.page) {
        if (row._creationTime >= j.start) {
          reachedNew = true; // made after the job began: triggers already counted it
          break;
        }
        const e = await countersFor(ctx, row.userId, cache);
        if (table === "threads") threadContribution(row as Doc<"threads">, e.c, 1);
        else draftContribution(row as Doc<"drafts">, e.c, 1);
        last = row._creationTime;
      }
      for (const e of cache.values()) await ctx.db.patch(e.id, tidy(e.c));
      const done = res.isDone || reachedNew;
      const upTo = table === "threads" ? { threadsUpTo: done ? j.start : last } : { draftsUpTo: done ? j.start : last };
      const next = done ? { phase: table === "threads" ? "drafts" : "finish", cursor: null } : { cursor: res.continueCursor };
      await ctx.db.patch(j._id, { ...upTo, ...next, processed: j.processed + res.page.length, updatedAt: now });
    } else if (j.phase === "finish") {
      const res = await ctx.db.query("userCounters").paginate({ numItems: 200, cursor: j.cursor });
      for (const d of res.page) if (d.building) await ctx.db.patch(d._id, { building: undefined });
      await ctx.db.patch(j._id, res.isDone ? { phase: "done", cursor: null, updatedAt: now } : { cursor: res.continueCursor, updatedAt: now });
    }
    const after = await job(ctx);
    if (after && after.phase !== "done") await ctx.scheduler.runAfter(0, internal.migrations.countersStep, {});
  },
});

// ---------------- bodies and search text out of messages ----------------

export const bodiesStep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), moved: v.number() },
  handler: async (ctx, a) => {
    const res = await ctx.db.query("messages").paginate({ numItems: MESSAGE_PAGE, cursor: a.cursor });
    let moved = a.moved;
    for (const m of res.page) if (await splitLegacyMessage(ctx, m)) moved++;
    const now = Date.now();
    const state = await ctx.db.query("migrationState").withIndex("by_name", (q) => q.eq("name", "bodies")).unique();
    const row = { name: "bodies", phase: res.isDone ? "done" : "running", start: state?.start ?? now, threadsUpTo: 0, draftsUpTo: 0, cursor: res.isDone ? null : res.continueCursor, processed: moved, updatedAt: now };
    if (state) await ctx.db.replace(state._id, row);
    else await ctx.db.insert("migrationState", row);
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.migrations.bodiesStep, { cursor: res.continueCursor, moved });
  },
});
