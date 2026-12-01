// Resend usage, stored from the headers on its API responses. Shown only in Settings › Usage and limits,
// and in the echo line once it passes the user's warning line.
import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { maybeUser } from "./lib/auth";
import { dayKey, FREE, monthKey, planOf, untilUtcMidnight } from "./lib/usage";

export const record = internalMutation({
  args: {
    connectionId: v.id("resendConnections"),
    dailyUsed: v.optional(v.number()),
    monthlyUsed: v.optional(v.number()),
    rateLimit: v.optional(v.number()),
    rateRemaining: v.optional(v.number()),
    rateReset: v.optional(v.number()),
    stopped: v.optional(v.union(v.literal("daily"), v.literal("monthly"))),
  },
  handler: async (ctx, { connectionId, rateReset: _reset, stopped, ...seen }) => {
    const conn = await ctx.db.get(connectionId);
    if (!conn) return;
    const now = Date.now();
    const day = dayKey(now);
    const month = monthKey(now);
    const prev = await ctx.db.query("usage").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).unique();
    // A new UTC day or month starts from zero unless this response says otherwise.
    const next = {
      day,
      month,
      dailyUsed: seen.dailyUsed ?? (prev?.day === day ? prev.dailyUsed : undefined),
      monthlyUsed: seen.monthlyUsed ?? (prev?.month === month ? prev.monthlyUsed : undefined),
      rateLimit: seen.rateLimit ?? prev?.rateLimit,
      rateRemaining: seen.rateRemaining ?? prev?.rateRemaining,
      stopped: stopped
        ? { kind: stopped, at: now }
        : prev?.stopped && (prev.stopped.kind === "daily" ? dayKey(prev.stopped.at) === day : monthKey(prev.stopped.at) === month)
          ? prev.stopped
          : undefined,
      at: now,
    };
    if (prev) await ctx.db.patch(prev._id, next);
    else await ctx.db.insert("usage", { connectionId, userId: conn.userId, ...next });
  },
});

const STORAGE_SCAN = 20_000;

/** Everything Settings › Usage and limits shows. Limits are known on Free; paid plans report usage only. */
export const get = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return null;
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    const u = conn ? await ctx.db.query("usage").withIndex("by_connection", (q) => q.eq("connectionId", conn._id)).unique() : null;
    const now = Date.now();
    const today = u?.day === dayKey(now) ? u.dailyUsed : undefined;
    const month = u?.month === monthKey(now) ? u.monthlyUsed : undefined;
    const plan = planOf({ dailyUsed: u?.dailyUsed, monthlyUsed: u?.monthlyUsed });
    const files = await ctx.db.query("attachments").withIndex("by_user", (q) => q.eq("userId", userId)).take(STORAGE_SCAN);
    return {
      plan,
      seenAt: u?.at ?? null,
      daily: plan === "free" ? { used: today ?? 0, limit: FREE.daily, resetsIn: untilUtcMidnight(now) } : null,
      monthly: month !== undefined || plan === "free" ? { used: month ?? 0, limit: plan === "free" ? FREE.monthly : null } : null,
      rate: u?.rateLimit !== undefined ? { limit: u.rateLimit, used: Math.max(0, u.rateLimit - (u.rateRemaining ?? u.rateLimit)) } : null,
      storage: { bytes: files.reduce((s, f) => s + (f.copiedFrom ? 0 : f.size), 0), files: files.length, partial: files.length === STORAGE_SCAN },
      stopped: u?.stopped && (u.stopped.kind === "daily" ? dayKey(u.stopped.at) === dayKey(now) : monthKey(u.stopped.at) === monthKey(now)) ? u.stopped : null,
    };
  },
});
