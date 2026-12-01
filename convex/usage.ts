// Resend usage, stored from the headers on its API responses. Shown only in Settings › Usage and limits,
// and in the echo line once it passes the user's warning line.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { dayKey, monthKey } from "./lib/usage";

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
