// The write half of receiving mail, batched.
//
// An ingest action does the slow, parallel work (Resend API, downloads, storage uploads) and then only appends a
// row to inboundQueue: a new document every time, so concurrent ingests never conflict. One drain per user takes
// the queued rows in order and applies them in a single transaction. A burst of 100 newsletters is then a couple
// of commits instead of 100: the sidebar counters, rule hit counts and alias stats are written once per batch, and
// every open query re-runs once per batch instead of once per message.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { internalMutation } from "./functions";
import { inboundMessage } from "./schema";
import { applyInbound } from "./mail";
import { applyAliasInbound } from "./aliases";

/** How long the first message of a burst waits for company. Small next to mail delivery itself. */
export const DRAIN_DELAY_MS = 750;
/** Rows applied per transaction (each is a handful of reads and writes; well inside Convex's limits). */
export const DRAIN_BATCH = 40;
const MAX_ATTEMPTS = 5;

/** Everything ingest needs to know before calling Resend, in one round trip. */
export const start = internalQuery({
  args: { connectionId: v.id("resendConnections"), emailId: v.string() },
  handler: async (ctx, a) => {
    const conn = await ctx.db.get(a.connectionId);
    const prior = (await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", a.emailId)).first())?.outcome ?? null;
    return { userId: conn?.userId ?? null, prior };
  },
});

/** Queues one received message, marks it seen, and makes sure a drain is coming. */
export const enqueue = internalMutation({
  args: { message: v.object(inboundMessage), forwarded: v.number() },
  handler: async (ctx, a) => {
    const userId = a.message.userId;
    const now = Date.now();
    // Rows already waiting mean a drain is already scheduled (the one that queued the first of them). Reading only
    // the first row keeps this read out of the way of other enqueues, which add rows after it.
    const waiting = await ctx.db
      .query("inboundQueue")
      .withIndex("by_user", (i) => i.eq("userId", userId))
      .first();
    await ctx.db.insert("inboundQueue", { userId, message: a.message, forwarded: a.forwarded, attempts: 0, enqueuedAt: now });
    const seen = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", a.message.resendId)).first();
    if (seen) await ctx.db.patch(seen._id, { outcome: "queued", at: now });
    else await ctx.db.insert("inboundSeen", { resendId: a.message.resendId, userId, outcome: "queued", at: now });
    if (!waiting) await ctx.scheduler.runAfter(DRAIN_DELAY_MS, internal.inbound.drain, { userId });
  },
});

/**
 * Applies queued messages for one user until the queue is empty. Each batch is one transaction: if any message in
 * it throws, nothing in the batch is written, and the drain falls back to one message at a time so a single bad
 * message is set aside (after a few tries) instead of holding up everything behind it.
 */
export const drain = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    for (let round = 0; round < 25; round++) {
      let r: { applied: number; more: boolean };
      try {
        r = await ctx.runMutation(internal.inbound.applyBatch, { userId, limit: DRAIN_BATCH });
      } catch {
        try {
          r = await ctx.runMutation(internal.inbound.applyBatch, { userId, limit: 1 });
        } catch (e) {
          await ctx.runMutation(internal.inbound.setAside, { userId, error: e instanceof Error ? e.message : String(e) });
          continue;
        }
      }
      if (!r.more) return;
    }
    await ctx.scheduler.runAfter(0, internal.inbound.drain, { userId }); // a very long queue: carry on in a new action
  },
});

/** The oldest `limit` queued messages, applied in one transaction. */
export const applyBatch = internalMutation({
  args: { userId: v.id("users"), limit: v.number() },
  handler: async (ctx, { userId, limit }) => {
    const rows = await ctx.db
      .query("inboundQueue")
      .withIndex("by_user", (i) => i.eq("userId", userId))
      .take(limit + 1);
    const batch = rows.slice(0, limit);
    for (const row of batch) {
      const r = await applyInbound(ctx, row.message);
      if (row.message.aliasId) await applyAliasInbound(ctx, { aliasId: row.message.aliasId, sender: row.message.from.address, forwarded: row.forwarded });
      await markOutcome(ctx, row.message.resendId, r.stored ? "stored" : "duplicate");
      await ctx.db.delete(row._id);
    }
    return { applied: batch.length, more: rows.length > limit };
  },
});

/** The oldest queued message failed on its own: count the try, and drop it (recorded as failed) after a few. */
export const setAside = internalMutation({
  args: { userId: v.id("users"), error: v.string() },
  handler: async (ctx, { userId, error }) => {
    const row = await ctx.db
      .query("inboundQueue")
      .withIndex("by_user", (i) => i.eq("userId", userId))
      .first();
    if (!row) return;
    const attempts = row.attempts + 1;
    if (attempts < MAX_ATTEMPTS) {
      // Behind the rest of the queue, so the next messages go first.
      await ctx.db.patch(row._id, { attempts, enqueuedAt: Date.now() });
      return;
    }
    await markOutcome(ctx, row.message.resendId, `failed: ${error}`.slice(0, 300));
    await ctx.db.delete(row._id);
  },
});

async function markOutcome(ctx: Parameters<typeof applyInbound>[0], resendId: string, outcome: string) {
  const seen = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", resendId)).first();
  if (seen) await ctx.db.patch(seen._id, { outcome, at: Date.now() });
}
