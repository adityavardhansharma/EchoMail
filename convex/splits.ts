// Custom splits for the Split view: saved searches.
import { v } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { fail, maybeUser, requireUser } from "./lib/auth";

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    return (await ctx.db.query("splits").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).map((s) => ({ id: s._id, name: s.name, query: s.query }));
  },
});

export const create = mutation({
  args: { sessionToken: v.string(), name: v.string(), query: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const name = a.name.trim().slice(0, 40);
    if (!name || !a.query.trim()) fail("A split needs a name and a search.");
    const all = await ctx.db.query("splits").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    if (all.length >= 8) fail("Eight splits is the limit.");
    return ctx.db.insert("splits", { userId, name, query: a.query.trim().slice(0, 300), order: all.length + 1 });
  },
});

export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("splits") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const e = await ctx.db.get(a.id);
    if (e && e.userId === userId) await ctx.db.delete(e._id);
  },
});
