import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { viewMode } from "./schema";
import { maybeUser, requireUser } from "./lib/auth";

export const DEFAULTS = { viewMode: "classic" as const, undoSeconds: 10, screener: false, followUpDays: 0, coach: true, onboarded: false, usageWarnAt: 80, notifyLowQuota: true, bundles: true };
export type Settings = Omit<Doc<"settings">, "_id" | "_creationTime" | "userId">;

export async function settingsFor(ctx: QueryCtx, userId: Id<"users">): Promise<Settings & { _id?: Id<"settings"> }> {
  const s = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  return s ?? { ...DEFAULTS };
}

export const get = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return null;
    const { _id, ...s } = await settingsFor(ctx, userId);
    const today = new Date().toISOString().slice(0, 10);
    return { ...DEFAULTS, ...s, doneToday: s.doneToday?.day === today ? s.doneToday : null, exists: !!_id };
  },
});

export const update = mutation({
  args: {
    sessionToken: v.string(),
    viewMode: v.optional(viewMode),
    undoSeconds: v.optional(v.number()),
    screener: v.optional(v.boolean()),
    followUpDays: v.optional(v.number()),
    coach: v.optional(v.boolean()),
    onboarded: v.optional(v.boolean()),
    postalAddress: v.optional(v.string()),
    usageWarnAt: v.optional(v.number()),
    notifyLowQuota: v.optional(v.boolean()),
    bundles: v.optional(v.boolean()),
    /** The phone app: true marks the phone lessons as seen (now), false asks for them again. */
    phoneLessons: v.optional(v.boolean()),
  },
  handler: async (ctx, { sessionToken, phoneLessons, ...rest }) => {
    const patch: Partial<Settings> = { ...rest };
    if (phoneLessons !== undefined) patch.phoneLessonsAt = phoneLessons ? Date.now() : undefined;
    const userId = await requireUser(ctx, sessionToken);
    if (patch.undoSeconds !== undefined) patch.undoSeconds = Math.max(0, Math.min(30, Math.round(patch.undoSeconds)));
    if (patch.followUpDays !== undefined) patch.followUpDays = Math.max(0, Math.min(60, Math.round(patch.followUpDays)));
    if (patch.usageWarnAt !== undefined) patch.usageWarnAt = [70, 80, 90].includes(patch.usageWarnAt) ? patch.usageWarnAt : 80;
    if (patch.postalAddress !== undefined) patch.postalAddress = patch.postalAddress.trim().slice(0, 300);
    const existing = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    const extra = patch.screener && !existing?.screener ? { screenerSince: Date.now() } : {};
    if (existing) await ctx.db.patch(existing._id, { ...patch, ...extra });
    else await ctx.db.insert("settings", { userId, ...DEFAULTS, ...patch, ...extra });
  },
});

/** Inbox zero moment: how many threads were cleared today. */
export async function countDone(ctx: import("./_generated/server").MutationCtx, userId: Id<"users">, n: number) {
  if (n <= 0) return;
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const s = await ctx.db.query("settings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  const prev = s?.doneToday?.day === day ? s.doneToday : { day, count: 0, firstAt: now, lastAt: now };
  const doneToday = { day, count: prev.count + n, firstAt: prev.firstAt, lastAt: now };
  if (s) await ctx.db.patch(s._id, { doneToday });
  else await ctx.db.insert("settings", { userId, ...DEFAULTS, doneToday });
}
