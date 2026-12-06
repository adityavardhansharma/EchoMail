// Cron: tables that only ever grew. Bounded batches by index; reschedules itself while there's more.
import { internal } from "./_generated/api";
import { internalMutation } from "./functions";

const DAY = 86_400_000;
const BATCH = 400;

export const prune = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let more = false;
    // Webhook payloads: Svix retries for a few days; after a month they're only noise.
    const events = await ctx.db.query("webhookEvents").withIndex("by_received", (i) => i.lt("receivedAt", now - 30 * DAY)).take(BATCH);
    for (const e of events) await ctx.db.delete(e._id);
    more ||= events.length === BATCH;
    // Dedupe marks for received mail: reconciliation only looks back at the newest 50, and messages dedupe by id.
    const seen = await ctx.db.query("inboundSeen").withIndex("by_at", (i) => i.lt("at", now - 60 * DAY)).take(BATCH);
    for (const s of seen) await ctx.db.delete(s._id);
    more ||= seen.length === BATCH;
    if (more) await ctx.scheduler.runAfter(1_000, internal.housekeeping.prune, {});
    return { events: events.length, seen: seen.length };
  },
});
