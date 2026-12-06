import { v } from "convex/values";
import { query } from "./_generated/server";
import { mutation } from "./functions";
import { ruleActions, ruleCondition } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { describeRule } from "./lib/rules";
import { parseAddress } from "./lib/mail";

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const all = await ctx.db.query("rules").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    return all.map((r) => ({ id: r._id, name: r.name, enabled: r.enabled, when: r.when, then: r.then, hits: r.hits, summary: describeRule(r.when) }));
  },
});

function check(when: typeof ruleCondition.type, then: typeof ruleActions.type) {
  if (!when.from && !when.to && !when.subject && when.hasAttachment === undefined && !when.list) fail("Add at least one condition.");
  if (!then.label && !then.moveTo && !then.markRead && !then.star && !then.kind && !then.forwardTo) fail("Add at least one action.");
  if (then.forwardTo && !parseAddress(then.forwardTo)) fail("Forward to a full email address.");
  if (then.label && then.label.length > 40) fail("Keep labels under 40 characters.");
}

export const save = mutation({
  args: { sessionToken: v.string(), id: v.optional(v.id("rules")), name: v.string(), enabled: v.boolean(), when: ruleCondition, then: ruleActions },
  handler: async (ctx, { sessionToken, id, ...r }) => {
    const userId = await requireUser(ctx, sessionToken);
    check(r.when, r.then);
    const name = r.name.trim().slice(0, 80) || describeRule(r.when);
    if (id) {
      const e = await ctx.db.get(id);
      if (!e || e.userId !== userId) fail("That rule is gone.");
      await ctx.db.patch(id, { ...r, name });
      return id;
    }
    const last = await ctx.db.query("rules").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").first();
    return ctx.db.insert("rules", { userId, ...r, name, order: (last?.order ?? 0) + 1, hits: 0, createdAt: Date.now() });
  },
});

export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("rules") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const e = await ctx.db.get(a.id);
    if (e && e.userId === userId) await ctx.db.delete(e._id);
  },
});
