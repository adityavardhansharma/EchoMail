// Data migration jobs to bring existing Convex data fully up to the latest schema and storage layout.
// Every step is small, idempotent, and resumable via `migrationState`.
//
// Run all migrations after deploying:
//   pnpm exec convex run migrations:start            (add --prod for production)
//   pnpm exec convex run migrations:status           (add --prod for production)
//   pnpm exec convex run migrations:audit            (add --prod for production)
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import { draftContribution, emptyCounters, internalMutation, threadContribution, tidy, type Counters } from "./functions";
import { splitLegacyMessage } from "./lib/messages";
import { blobRef } from "./schema";

const THREAD_PAGE = 300; // thread docs are small
const DRAFT_PAGE = 40; // drafts carry their body (≤400 KB)
const MESSAGE_PAGE = 8; // legacy message docs can be ~700 KB each
const USER_PAGE = 100;
const LIST_PAGE = 20;
const MERGE_PAGE = 200;
const OFFLOAD_PAGE = 12;
const INLINE_HTML_MAX = 8_192; // keep in sync with ingest.ts & historyActions.ts

const LIST_STATUSES = ["pending", "subscribed", "unsubscribed", "bounced", "complained"] as const;

type JobName = "counters" | "bodies" | "lists" | "merges" | "offloadBodies";

export const start = internalMutation({
  args: {
    only: v.optional(
      v.union(v.literal("counters"), v.literal("bodies"), v.literal("lists"), v.literal("merges"), v.literal("offloadBodies")),
    ),
  },
  handler: async (ctx, a) => {
    const want = (name: JobName) => !a.only || a.only === name;
    if (want("counters")) await ctx.scheduler.runAfter(0, internal.migrations.countersBegin, {});
    if (want("lists")) await ctx.scheduler.runAfter(0, internal.migrations.listsStep, { cursor: null, processed: 0 });
    if (want("merges")) await ctx.scheduler.runAfter(0, internal.migrations.mergesStep, { cursor: null, processed: 0 });
    if (want("bodies")) {
      // Chain offloadBodies right after bodies finishes when running a full migration so newly split
      // legacy messages with >8 KB HTML are also offloaded to gzipped R2.
      await ctx.scheduler.runAfter(0, internal.migrations.bodiesStep, {
        cursor: null,
        moved: 0,
        chainOffload: !a.only,
      });
    } else if (want("offloadBodies")) {
      await ctx.scheduler.runAfter(0, internal.migrationActions.offloadBodiesStep, { cursor: null, offloaded: 0 });
    }
  },
});

export const status = internalQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("migrationState").collect(),
});

async function upsertJobState(
  ctx: { db: import("./_generated/server").MutationCtx["db"] },
  name: string,
  patch: { phase: string; cursor: string | null; processed: number },
) {
  const now = Date.now();
  const state = await ctx.db.query("migrationState").withIndex("by_name", (q) => q.eq("name", name)).unique();
  const row = {
    name,
    phase: patch.phase,
    start: state?.start ?? now,
    threadsUpTo: state?.threadsUpTo ?? 0,
    draftsUpTo: state?.draftsUpTo ?? 0,
    cursor: patch.cursor,
    processed: patch.processed,
    updatedAt: now,
  };
  if (state) await ctx.db.replace(state._id, row);
  else await ctx.db.insert("migrationState", row);
}

// ---------------- counters (+ ensure every user & aliasesOn) ----------------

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

async function countersFor(
  ctx: { db: import("./_generated/server").MutationCtx["db"] },
  userId: Id<"users">,
  cache: Map<string, { id: Id<"userCounters">; c: Counters }>,
) {
  const hit = cache.get(userId);
  if (hit) return hit;
  const doc = await ctx.db.query("userCounters").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  let entry;
  if (doc) {
    const { _id, _creationTime, userId: _u, building: _b, aliasesOn: _a, ...c } = doc;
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
      for (const d of res.page) await ctx.db.patch(d._id, { ...emptyCounters(), aliasesOn: undefined, building: true });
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
      const next = done ? { phase: table === "threads" ? "drafts" : "users", cursor: null } : { cursor: res.continueCursor };
      await ctx.db.patch(j._id, { ...upTo, ...next, processed: j.processed + res.page.length, updatedAt: now });
    } else if (j.phase === "users") {
      // Ensure every user (even one with 0 threads/drafts) has a userCounters doc and exact aliasesOn.
      const res = await ctx.db.query("users").paginate({ numItems: USER_PAGE, cursor: j.cursor });
      for (const u of res.page) {
        const aliasesOn = (
          await ctx.db.query("aliases").withIndex("by_user_status", (q) => q.eq("userId", u._id).eq("status", "on")).collect()
        ).length;
        const doc = await ctx.db.query("userCounters").withIndex("by_user", (q) => q.eq("userId", u._id)).unique();
        if (doc) await ctx.db.patch(doc._id, { aliasesOn });
        else await ctx.db.insert("userCounters", { userId: u._id, ...emptyCounters(), aliasesOn, building: true });
      }
      await ctx.db.patch(
        j._id,
        res.isDone
          ? { phase: "finish", cursor: null, processed: j.processed + res.page.length, updatedAt: now }
          : { cursor: res.continueCursor, processed: j.processed + res.page.length, updatedAt: now },
      );
    } else if (j.phase === "finish") {
      const res = await ctx.db.query("userCounters").paginate({ numItems: 200, cursor: j.cursor });
      for (const d of res.page) if (d.building) await ctx.db.patch(d._id, { building: undefined });
      await ctx.db.patch(j._id, res.isDone ? { phase: "done", cursor: null, updatedAt: now } : { cursor: res.continueCursor, updatedAt: now });
    }
    const after = await job(ctx);
    if (after && after.phase !== "done") await ctx.scheduler.runAfter(0, internal.migrations.countersStep, {});
  },
});

// ---------------- lists.counts ----------------

export const listsStep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), processed: v.number() },
  handler: async (ctx, a) => {
    const res = await ctx.db.query("lists").paginate({ numItems: LIST_PAGE, cursor: a.cursor });
    for (const l of res.page) {
      const lengths = await Promise.all(
        LIST_STATUSES.map((st) =>
          ctx.db
            .query("listContacts")
            .withIndex("by_list_status", (q) => q.eq("listId", l._id).eq("status", st))
            .collect()
            .then((rows) => rows.length),
        ),
      );
      const counts = {
        pending: lengths[0],
        subscribed: lengths[1],
        unsubscribed: lengths[2],
        bounced: lengths[3],
        complained: lengths[4],
      };
      await ctx.db.patch(l._id, { counts });
    }
    const processed = a.processed + res.page.length;
    await upsertJobState(ctx, "lists", {
      phase: res.isDone ? "done" : "running",
      cursor: res.isDone ? null : res.continueCursor,
      processed,
    });
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.migrations.listsStep, { cursor: res.continueCursor, processed });
  },
});

// ---------------- threads.hasMerges ----------------

export const mergesStep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), processed: v.number() },
  handler: async (ctx, a) => {
    const res = await ctx.db.query("threadMerges").paginate({ numItems: MERGE_PAGE, cursor: a.cursor });
    const seen = new Set<string>();
    let updated = a.processed;
    for (const rec of res.page) {
      if (seen.has(rec.intoId)) continue;
      seen.add(rec.intoId);
      const t = await ctx.db.get(rec.intoId);
      if (t && !t.hasMerges) {
        await ctx.db.patch(t._id, { hasMerges: true });
        updated++;
      }
    }
    await upsertJobState(ctx, "merges", {
      phase: res.isDone ? "done" : "running",
      cursor: res.isDone ? null : res.continueCursor,
      processed: updated,
    });
    if (!res.isDone) await ctx.scheduler.runAfter(0, internal.migrations.mergesStep, { cursor: res.continueCursor, processed: updated });
  },
});

// ---------------- bodies and search text out of messages ----------------

export const bodiesStep = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), moved: v.number(), chainOffload: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const res = await ctx.db.query("messages").paginate({ numItems: MESSAGE_PAGE, cursor: a.cursor });
    let moved = a.moved;
    for (const m of res.page) if (await splitLegacyMessage(ctx, m)) moved++;
    await upsertJobState(ctx, "bodies", {
      phase: res.isDone ? "done" : "running",
      cursor: res.isDone ? null : res.continueCursor,
      processed: moved,
    });
    if (!res.isDone) {
      await ctx.scheduler.runAfter(0, internal.migrations.bodiesStep, {
        cursor: res.continueCursor,
        moved,
        chainOffload: a.chainOffload,
      });
    } else if (a.chainOffload) {
      await ctx.scheduler.runAfter(0, internal.migrationActions.offloadBodiesStep, { cursor: null, offloaded: 0 });
    }
  },
});

// ---------------- offload >8 KB HTML bodies to pre-gzipped R2 ----------------

export const offloadBodiesPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const res = await ctx.db.query("messageBodies").paginate({ numItems: OFFLOAD_PAGE, cursor: a.cursor });
    const enc = new TextEncoder();
    const candidates: { bodyId: Id<"messageBodies">; messageId: Id<"messages">; userId: Id<"users">; html: string; alreadyHasBlob: boolean }[] = [];
    for (const b of res.page) {
      if (!b.html) continue;
      if (enc.encode(b.html).byteLength <= INLINE_HTML_MAX) continue;
      const m = await ctx.db.get(b.messageId);
      if (!m) continue;
      candidates.push({ bodyId: b._id, messageId: m._id, userId: m.userId, html: b.html, alreadyHasBlob: !!m.bodyBlob });
    }
    return { candidates, isDone: res.isDone, continueCursor: res.continueCursor };
  },
});

export const offloadBodiesApply = internalMutation({
  args: {
    updates: v.array(v.object({ bodyId: v.id("messageBodies"), messageId: v.id("messages"), blob: v.optional(blobRef) })),
    isDone: v.boolean(),
    continueCursor: v.string(),
    offloaded: v.number(),
  },
  handler: async (ctx, a) => {
    let applied = 0;
    for (const u of a.updates) {
      const m = await ctx.db.get(u.messageId);
      const b = await ctx.db.get(u.bodyId);
      if (!m || !b) continue;
      if (!m.bodyBlob && u.blob) await ctx.db.patch(m._id, { bodyBlob: u.blob });
      if (b.text === undefined) await ctx.db.delete(b._id);
      else await ctx.db.patch(b._id, { html: undefined });
      applied++;
    }
    const total = a.offloaded + applied;
    await upsertJobState(ctx, "offloadBodies", {
      phase: a.isDone ? "done" : "running",
      cursor: a.isDone ? null : a.continueCursor,
      processed: total,
    });
    return { total };
  },
});

// ---------------- readiness audit ----------------

export const audit = internalQuery({
  args: {},
  handler: async (ctx) => {
    const enc = new TextEncoder();
    const [users, counters, lists, merges, messages, bodies, states] = await Promise.all([
      ctx.db.query("users").take(500),
      ctx.db.query("userCounters").take(500),
      ctx.db.query("lists").take(500),
      ctx.db.query("threadMerges").take(500),
      ctx.db.query("messages").take(500),
      ctx.db.query("messageBodies").take(500),
      ctx.db.query("migrationState").collect(),
    ]);
    const counterByUser = new Map(counters.map((c) => [c.userId as string, c]));
    const usersMissingCounters = users.filter((u) => !counterByUser.has(u._id)).length;
    const usersMissingAliasesOn = users.filter((u) => counterByUser.get(u._id)?.aliasesOn === undefined).length;
    const countersBuilding = counters.filter((c) => c.building).length;
    const listsMissingCounts = lists.filter((l) => !l.counts).length;
    let mergesMissingFlag = 0;
    const checkedMergeThreads = new Set<string>();
    for (const rec of merges) {
      if (checkedMergeThreads.has(rec.intoId)) continue;
      checkedMergeThreads.add(rec.intoId);
      const t = await ctx.db.get(rec.intoId);
      if (t && !t.hasMerges) mergesMissingFlag++;
    }
    const legacyMessages = messages.filter((m) => m.text !== undefined || m.html !== undefined || m.searchText !== undefined).length;
    const messagesWithBodyBlob = messages.filter((m) => !!m.bodyBlob).length;
    const largeInlineBodies = bodies.filter((b) => b.html && enc.encode(b.html).byteLength > INLINE_HTML_MAX).length;
    return {
      sampled: { users: users.length, lists: lists.length, merges: merges.length, messages: messages.length, messageBodies: bodies.length },
      needsMigration: {
        usersMissingCounters,
        usersMissingAliasesOn,
        countersBuilding,
        listsMissingCounts,
        mergesMissingFlag,
        legacyMessages,
        largeInlineBodies,
      },
      messagesWithBodyBlob,
      jobs: states.map((s) => ({ name: s.name, phase: s.phase, processed: s.processed })),
    };
  },
});
