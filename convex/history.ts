// Earlier mail from Resend for one address: the job's state. The Resend calls are in historyActions.ts.
//
// A run scans Resend's lists (received, then sent) and keeps what belongs to the address as historyItems, then
// fetches and stores those oldest first through the import path (imports.ts), which threads and files past mail
// without rules, forwards, the Screener or notifications. Every step is resumable: the list cursor and the items
// live here, a stale step (older `gen`) stops itself, and a cron restarts runs whose step died.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type MutationCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { importedMessage, storeImported } from "./imports";

const ACTIVE = ["queued", "scanning", "fetching"] as const;
const isActive = (r: Doc<"historyRuns">) => (ACTIVE as readonly string[]).includes(r.status);
/** A step writes at least every few seconds while working; this long without a write means it died. */
const STALL_MS = 10 * 60_000;

function view(r: Doc<"historyRuns">) {
  return {
    id: r._id,
    addressId: r.addressId,
    address: r.address,
    trigger: r.trigger,
    status: r.status,
    phase: r.phase,
    scanned: r.scanned,
    found: r.found,
    done: r.done,
    imported: r.imported,
    duplicates: r.duplicates,
    failed: r.failed,
    received: r.received,
    sent: r.sent,
    note: r.note ?? null,
    error: r.error ?? null,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt ?? null,
  };
}
export type HistoryRunView = ReturnType<typeof view>;

/** The latest run for each of the user's addresses. */
export const latest = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    // One indexed read per address: the latest run, however old (not limited to the user's newest N runs).
    const addresses = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const runs = await Promise.all(addresses.map((a) => ctx.db.query("historyRuns").withIndex("by_address", (i) => i.eq("addressId", a._id)).order("desc").first()));
    return runs.filter((r): r is Doc<"historyRuns"> => !!r).map(view);
  },
});

/**
 * Starts (or joins) a run for an address. Shared by the Fetch button and address creation. With another run of
 * the user's in progress it waits as "queued": one at a time keeps the Resend account inside its rate limit.
 */
export async function startRun(ctx: MutationCtx, userId: Id<"users">, address: Doc<"addresses">, trigger: "auto" | "manual"): Promise<Id<"historyRuns"> | null> {
  const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", userId)).unique();
  if (!conn) {
    if (trigger === "manual") fail("Connect Resend first.");
    return null;
  }
  if (conn.status === "reconnect") {
    // An automatic run would only fail on its first call; the address row offers Fetch once reconnected.
    if (trigger === "manual") fail("Reconnect Resend first: EchoMail can't read your Resend account right now.");
    return null;
  }
  const mine = await ctx.db.query("historyRuns").withIndex("by_address", (i) => i.eq("addressId", address._id)).order("desc").first();
  if (mine && isActive(mine)) return mine._id;
  const busy = await activeRun(ctx, userId);
  const now = Date.now();
  const id = await ctx.db.insert("historyRuns", {
    userId,
    addressId: address._id,
    address: address.address,
    trigger,
    status: busy ? "queued" : "scanning",
    phase: "received",
    pages: 0,
    scanned: 0,
    found: 0,
    done: 0,
    imported: 0,
    duplicates: 0,
    failed: 0,
    received: 0,
    sent: 0,
    gen: 1,
    startedAt: now,
    updatedAt: now,
  });
  if (!busy) await ctx.scheduler.runAfter(0, internal.historyActions.step, { runId: id, gen: 1 });
  return id;
}

async function activeRun(ctx: MutationCtx, userId: Id<"users">): Promise<Doc<"historyRuns"> | null> {
  for (const s of ["scanning", "fetching"] as const) {
    const r = await ctx.db.query("historyRuns").withIndex("by_user_status", (i) => i.eq("userId", userId).eq("status", s)).first();
    if (r) return r;
  }
  return null;
}

export const start = mutation({
  args: { sessionToken: v.string(), addressId: v.id("addresses") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const address = await ctx.db.get(a.addressId);
    if (!address || address.userId !== userId) fail("That address isn't yours.");
    return await startRun(ctx, userId, address, "manual");
  },
});

export const cancel = mutation({
  args: { sessionToken: v.string(), runId: v.id("historyRuns") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const r = await ctx.db.get(a.runId);
    if (!r || r.userId !== userId) fail("That fetch is gone.");
    if (isActive(r)) await settle(ctx, r, "cancelled");
  },
});

/** Stops every run for an address that is going away. */
export async function cancelForAddress(ctx: MutationCtx, addressId: Id<"addresses">) {
  for (const r of await ctx.db.query("historyRuns").withIndex("by_address", (i) => i.eq("addressId", addressId)).collect()) {
    if (isActive(r)) await settle(ctx, r, "cancelled");
  }
}

/** Ends a run, clears its items, and starts the user's next queued run. */
async function settle(ctx: MutationCtx, r: Doc<"historyRuns">, status: "done" | "failed" | "cancelled", error?: string) {
  const now = Date.now();
  await ctx.db.patch(r._id, { status, gen: r.gen + 1, updatedAt: now, finishedAt: now, ...(error ? { error: error.slice(0, 300) } : {}) });
  await ctx.scheduler.runAfter(0, internal.history.clearItems, { runId: r._id });
  // Hand over to the next queued run, unless another run is still going (cancelling a queued run, say).
  const next = (await activeRun(ctx, r.userId)) ? null : await ctx.db.query("historyRuns").withIndex("by_user_status", (i) => i.eq("userId", r.userId).eq("status", "queued")).first();
  if (next) {
    await ctx.db.patch(next._id, { status: "scanning", gen: next.gen + 1, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.historyActions.step, { runId: next._id, gen: next.gen + 1 });
  }
}

// ---------- internal: the step's reads and writes ----------

/** The run, if this step still owns it. */
export const load = internalQuery({
  args: { runId: v.id("historyRuns"), gen: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.runId);
    if (!r || r.gen !== a.gen || (r.status !== "scanning" && r.status !== "fetching")) return null;
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", r.userId)).unique();
    const addressGone = !(await ctx.db.get(r.addressId));
    return { userId: r.userId, addressGone, status: r.status, phase: r.phase, cursor: r.cursor ?? null, pages: r.pages, address: r.address, connectionId: conn?._id ?? null };
  },
});

/** One listed page: keeps the matches, moves the cursor, and moves on to sent mail, then to fetching. */
export const addScanned = internalMutation({
  args: {
    runId: v.id("historyRuns"),
    gen: v.number(),
    scanned: v.number(),
    items: v.array(v.object({ resendId: v.string(), direction: v.union(v.literal("in"), v.literal("out")), at: v.number() })),
    cursor: v.optional(v.string()),
    phaseDone: v.boolean(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.runId);
    if (!r || r.gen !== a.gen || r.status !== "scanning") return false;
    let found = 0;
    for (const it of a.items) {
      if (await ctx.db.query("historyItems").withIndex("by_run_resend", (i) => i.eq("runId", r._id).eq("resendId", it.resendId)).first()) continue;
      await ctx.db.insert("historyItems", { runId: r._id, ...it, state: "pending" });
      found++;
    }
    const base = { scanned: r.scanned + a.scanned, found: r.found + found, updatedAt: Date.now(), ...(a.note ? { note: a.note } : {}) };
    if (!a.phaseDone) await ctx.db.patch(r._id, { ...base, cursor: a.cursor, pages: r.pages + 1 });
    else if (r.phase === "received") await ctx.db.patch(r._id, { ...base, phase: "sent", cursor: undefined, pages: 0 });
    else await ctx.db.patch(r._id, { ...base, status: "fetching", cursor: undefined });
    return true;
  },
});

/** The next items to fetch, oldest first. `known`: already stored (live mail, an EchoMail send, an earlier run), so no Resend call. */
export const pending = internalQuery({
  args: { runId: v.id("historyRuns"), limit: v.number() },
  handler: async (ctx, a) => {
    const items = await ctx.db.query("historyItems").withIndex("by_run", (i) => i.eq("runId", a.runId).eq("state", "pending")).take(a.limit);
    return Promise.all(
      items.map(async (x) => ({
        id: x._id,
        resendId: x.resendId,
        direction: x.direction,
        known: !!(await ctx.db.query("messages").withIndex("by_resend", (i) => i.eq("resendId", x.resendId)).first()),
      })),
    );
  },
});

/** One fetched email stored (or given up on). Returns false when the run was stopped meanwhile. */
export const storeItem = internalMutation({
  args: { runId: v.id("historyRuns"), gen: v.number(), itemId: v.id("historyItems"), message: v.optional(importedMessage), known: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.runId);
    if (!r || r.gen !== a.gen || r.status !== "fetching") return false;
    if (!(await ctx.db.get(r.addressId))) return false; // removed (or its domain pruned) meanwhile
    const item = await ctx.db.get(a.itemId);
    if (!item || item.state === "done") return true;
    let outcome: "imported" | "duplicate" | "failed" = a.known ? "duplicate" : "failed";
    if (a.message && !a.known) {
      const mine = new Map((await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", r.userId)).collect()).map((x) => [x.address, x._id] as const));
      outcome = await storeImported(ctx, r.userId, { placeIn: "inbox", resendId: item.resendId, keepFiled: true }, a.message, mine);
    }
    if (item.direction === "in" && outcome !== "failed") {
      // Live ingest and the reconcile cron skip it from now on (they may have dropped it before the inbox existed).
      const seen = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", item.resendId)).first();
      if (seen) await ctx.db.patch(seen._id, { outcome: `history ${outcome}`, at: Date.now() });
      else await ctx.db.insert("inboundSeen", { resendId: item.resendId, userId: r.userId, outcome: `history ${outcome}`, at: Date.now() });
    }
    await ctx.db.patch(item._id, { state: "done" });
    const imported = outcome === "imported";
    await ctx.db.patch(r._id, {
      done: r.done + 1,
      imported: r.imported + (imported ? 1 : 0),
      duplicates: r.duplicates + (outcome === "duplicate" ? 1 : 0),
      failed: r.failed + (outcome === "failed" ? 1 : 0),
      received: r.received + (imported && item.direction === "in" ? 1 : 0),
      sent: r.sent + (imported && item.direction === "out" ? 1 : 0),
      updatedAt: Date.now(),
    });
    return true;
  },
});

export const finish = internalMutation({
  args: { runId: v.id("historyRuns"), gen: v.number(), status: v.union(v.literal("done"), v.literal("failed"), v.literal("cancelled")), error: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.runId);
    if (!r || r.gen !== a.gen || !isActive(r)) return;
    await settle(ctx, r, a.status, a.error);
  },
});

/** Keeps a working step's run looking alive (long waits on Resend write nothing else). */
export const touch = internalMutation({
  args: { runId: v.id("historyRuns"), gen: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.runId);
    if (r && r.gen === a.gen && isActive(r)) await ctx.db.patch(r._id, { updatedAt: Date.now() });
  },
});

export const clearItems = internalMutation({
  args: { runId: v.id("historyRuns") },
  handler: async (ctx, { runId }) => {
    const r = await ctx.db.get(runId);
    if (r && isActive(r)) return; // restarted meanwhile: its items are in use
    const items = await ctx.db.query("historyItems").withIndex("by_run", (i) => i.eq("runId", runId)).take(500);
    for (const it of items) await ctx.db.delete(it._id);
    if (items.length === 500) await ctx.scheduler.runAfter(0, internal.history.clearItems, { runId });
  },
});

/** Cron: a run whose step died (deploy, crash, timeout) picks up where it was. */
export const revive = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - STALL_MS;
    let n = 0;
    for (const s of ["scanning", "fetching"] as const) {
      const stalled = await ctx.db.query("historyRuns").withIndex("by_status", (i) => i.eq("status", s).lt("updatedAt", cutoff)).take(50);
      for (const r of stalled) {
        await ctx.db.patch(r._id, { gen: r.gen + 1, updatedAt: Date.now() });
        await ctx.scheduler.runAfter(n++ * 1000, internal.historyActions.step, { runId: r._id, gen: r.gen + 1 });
      }
    }
    // A queued run with nothing ahead of it (the run before it ended without handing over).
    for (const q of await ctx.db.query("historyRuns").withIndex("by_status", (i) => i.eq("status", "queued").lt("updatedAt", cutoff)).take(50)) {
      if (await activeRun(ctx, q.userId)) continue;
      await ctx.db.patch(q._id, { status: "scanning", gen: q.gen + 1, updatedAt: Date.now() });
      await ctx.scheduler.runAfter(n++ * 1000, internal.historyActions.step, { runId: q._id, gen: q.gen + 1 });
    }
    return n;
  },
});
