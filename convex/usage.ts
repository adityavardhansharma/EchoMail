// Resend usage, stored from the headers on its API responses. Shown only in Settings › Usage and limits,
// and in the echo line once it passes the user's warning line.
import { v } from "convex/values";
import { query } from "./_generated/server";
import { internalMutation } from "./functions";
import { maybeUser } from "./lib/auth";
import { dayKey, FREE, monthKey, planOf, untilUtcMidnight, warning } from "./lib/usage";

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
    if (prev) {
      // Most calls report the same numbers: don't rewrite (and re-run every usage subscriber) for nothing.
      const { _id, _creationTime, connectionId: _c, userId: _u, at: prevAt, ...old } = prev;
      const { at: _a, ...fresh } = next;
      if (JSON.stringify(old) === JSON.stringify(Object.fromEntries(Object.entries(fresh).filter(([, x]) => x !== undefined))) && now - prevAt < 3_600_000) return;
      await ctx.db.patch(prev._id, next);
    }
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

/**
 * What the echo line needs, and nothing more: null while usage is under the user's line.
 * Kept separate from `get` so the whole app doesn't subscribe to the storage scan.
 */
export const status = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return null;
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    const u = conn ? await ctx.db.query("usage").withIndex("by_connection", (q) => q.eq("connectionId", conn._id)).unique() : null;
    if (!u) return null;
    const now = Date.now();
    const s = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    const line = s?.usageWarnAt ?? 80;
    const day = dayKey(now);
    if (u.stopped && (u.stopped.kind === "daily" ? dayKey(u.stopped.at) === day : monthKey(u.stopped.at) === monthKey(now)))
      return { kind: u.stopped.kind, stopped: true as const, left: 0, pct: 100, day, notify: s?.notifyLowQuota !== false };
    const free = planOf(u) === "free";
    if (free && u.day === day && u.dailyUsed !== undefined) {
      const w = warning(u.dailyUsed, FREE.daily, line);
      if (w.over) return { kind: "daily" as const, stopped: false as const, left: w.left, pct: w.pct, day, notify: s?.notifyLowQuota !== false, resetsIn: untilUtcMidnight(now) };
    }
    if (free && u.month === monthKey(now) && u.monthlyUsed !== undefined) {
      const w = warning(u.monthlyUsed, FREE.monthly, line);
      if (w.over) return { kind: "monthly" as const, stopped: false as const, left: w.left, pct: w.pct, day, notify: false };
    }
    return null;
  },
});
