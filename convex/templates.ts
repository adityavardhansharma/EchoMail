import { v } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { fail, maybeUser, requireUser } from "./lib/auth";

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const all = await ctx.db.query("templates").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    return all.map((t) => ({ id: t._id, kind: t.kind, name: t.name, subject: t.subject ?? null, body: t.body, updatedAt: t.updatedAt }));
  },
});

export const save = mutation({
  args: {
    sessionToken: v.string(),
    id: v.optional(v.id("templates")),
    kind: v.union(v.literal("template"), v.literal("snippet")),
    name: v.string(),
    subject: v.optional(v.string()),
    body: v.string(),
  },
  handler: async (ctx, { sessionToken, id, ...t }) => {
    const userId = await requireUser(ctx, sessionToken);
    const name = t.name.trim().slice(0, 80);
    if (!name) fail("Give it a name.");
    if (t.body.length > 50_000) fail("That's too long for a template.");
    const doc = { kind: t.kind, name, subject: t.subject?.slice(0, 998) || undefined, body: t.body, updatedAt: Date.now() };
    if (id) {
      const e = await ctx.db.get(id);
      if (!e || e.userId !== userId) fail("That template is gone.");
      await ctx.db.patch(id, doc);
      return id;
    }
    return ctx.db.insert("templates", { userId, ...doc });
  },
});

export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("templates") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const e = await ctx.db.get(a.id);
    if (e && e.userId === userId) await ctx.db.delete(e._id);
  },
});
