// Phase 6: Settings › Agents. The signed-in person creates, limits, revokes and audits agent keys here.
import { v } from "convex/values";
import { action, query } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { agentScope } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { randomToken, sha256Hex } from "./lib/crypto";
import { undoActions } from "./agentData";

const MAX_KEYS = 20;
const DAY = 86_400_000;
export const DEFAULT_SCOPES = ["read", "organize", "draft"] as const;

function cleanName(name: string): string {
  const n = name.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!n) fail("Give the key a name, like the agent that will use it.");
  return n;
}
const clampHold = (m: number) => Math.max(0, Math.min(24 * 60, Math.round(m)));
const clampRate = (n: number) => Math.max(1, Math.min(500, Math.round(n)));

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const keys = await ctx.db.query("agentKeys").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(100);
    const now = Date.now();
    const day = Math.floor(now / DAY);
    return keys.map((k) => ({
      id: k._id,
      name: k.name,
      prefix: k.prefix,
      scopes: k.scopes,
      sendHoldMinutes: k.sendHoldMinutes,
      sendsPerHour: k.sendsPerHour,
      createdAt: k.createdAt,
      expiresAt: k.expiresAt ?? null,
      revokedAt: k.revokedAt ?? null,
      lastUsedAt: k.lastUsedAt ?? null,
      callsToday: k.usageDay === day ? (k.callsToday ?? 0) : 0,
      sendsThisHour: k.sendWindowStart !== undefined && now - k.sendWindowStart < 3_600_000 ? (k.sendsInWindow ?? 0) : 0,
      active: !k.revokedAt && !(k.expiresAt && k.expiresAt < now),
    }));
  },
});

export const insertKey = internalMutation({
  args: {
    userId: v.id("users"),
    name: v.string(),
    keyHash: v.string(),
    prefix: v.string(),
    scopes: v.array(agentScope),
    sendHoldMinutes: v.number(),
    sendsPerHour: v.number(),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const live = (await ctx.db.query("agentKeys").withIndex("by_user", (i) => i.eq("userId", a.userId)).collect()).filter((k) => !k.revokedAt);
    if (live.length >= MAX_KEYS) fail(`${MAX_KEYS} active agent keys is the limit. Revoke one first.`);
    return ctx.db.insert("agentKeys", { ...a, createdAt: Date.now() });
  },
});

/** Makes a key and returns it once. Actions make the random value; mutations can't. */
export const create = action({
  args: {
    sessionToken: v.string(),
    name: v.string(),
    scopes: v.optional(v.array(agentScope)),
    sendHoldMinutes: v.optional(v.number()),
    sendsPerHour: v.optional(v.number()),
    expiresInDays: v.optional(v.number()),
  },
  handler: async (ctx, a): Promise<{ ok: true; id: Id<"agentKeys">; key: string } | { ok: false; error: string }> => {
    const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken: a.sessionToken });
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    const name = a.name.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) return { ok: false, error: "Give the key a name, like the agent that will use it." };
    const key = `emk_${randomToken(32)}`;
    const days = a.expiresInDays && a.expiresInDays > 0 ? Math.min(3650, Math.round(a.expiresInDays)) : undefined;
    try {
      const id = await ctx.runMutation(internal.agentKeys.insertKey, {
        userId,
        name,
        keyHash: await sha256Hex(key),
        prefix: key.slice(0, 10),
        scopes: [...new Set(a.scopes ?? DEFAULT_SCOPES)],
        sendHoldMinutes: clampHold(a.sendHoldMinutes ?? 5),
        sendsPerHour: clampRate(a.sendsPerHour ?? 20),
        ...(days ? { expiresAt: Date.now() + days * DAY } : {}),
      });
      return { ok: true, id, key };
    } catch (e) {
      const data = (e as { data?: { message?: string } }).data;
      return { ok: false, error: data?.message ?? "Couldn't create the key." };
    }
  },
});

export const update = mutation({
  args: {
    sessionToken: v.string(),
    id: v.id("agentKeys"),
    name: v.optional(v.string()),
    scopes: v.optional(v.array(agentScope)),
    sendHoldMinutes: v.optional(v.number()),
    sendsPerHour: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const k = await ctx.db.get(a.id);
    if (!k || k.userId !== userId) fail("That key is gone.");
    if (k.revokedAt) fail("That key was revoked.");
    await ctx.db.patch(k._id, {
      ...(a.name !== undefined ? { name: cleanName(a.name) } : {}),
      ...(a.scopes ? { scopes: [...new Set(a.scopes)] } : {}),
      ...(a.sendHoldMinutes !== undefined ? { sendHoldMinutes: clampHold(a.sendHoldMinutes) } : {}),
      ...(a.sendsPerHour !== undefined ? { sendsPerHour: clampRate(a.sendsPerHour) } : {}),
    });
  },
});

export const revoke = mutation({
  args: { sessionToken: v.string(), id: v.id("agentKeys") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const k = await ctx.db.get(a.id);
    if (!k || k.userId !== userId) return;
    if (!k.revokedAt) await ctx.db.patch(k._id, { revokedAt: Date.now() });
    // End any call in flight.
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (i) => i.eq("userId", userId)).collect()) {
      if (s.agentKeyId === k._id) await ctx.db.delete(s._id);
    }
  },
});

/** Revoked keys stay listed for their history; this removes one and its log. */
export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("agentKeys") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const k = await ctx.db.get(a.id);
    if (!k || k.userId !== userId) return;
    if (!k.revokedAt) fail("Revoke the key first.");
    for (const x of await ctx.db.query("agentActions").withIndex("by_key", (i) => i.eq("keyId", k._id)).collect()) await ctx.db.delete(x._id);
    await ctx.db.delete(k._id);
  },
});

export const activity = query({
  args: { sessionToken: v.string(), keyId: v.optional(v.id("agentKeys")), limit: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const n = Math.max(1, Math.min(200, a.limit ?? 50));
    const keyId = a.keyId;
    const rows = keyId
      ? await ctx.db.query("agentActions").withIndex("by_key", (i) => i.eq("keyId", keyId)).order("desc").take(n)
      : await ctx.db.query("agentActions").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(n);
    return rows
      .filter((x) => x.userId === userId)
      .map((x) => ({ id: x._id, keyName: x.keyName, tool: x.tool, summary: x.summary, count: x.count, runId: x.runId ?? null, undoable: x.undoable && !x.undoneAt, undoneAt: x.undoneAt ?? null, at: x.at }));
  },
});

/** The person undoes what an agent did: one action, or its whole run. */
export const undo = mutation({
  args: { sessionToken: v.string(), actionId: v.id("agentActions"), wholeRun: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ actions: number; threads: number }> => {
    const userId = await requireUser(ctx, a.sessionToken);
    const x = await ctx.db.get(a.actionId);
    if (!x || x.userId !== userId) fail("That action is gone.");
    return undoActions(ctx, {
      userId,
      keyId: x.keyId,
      ...(a.wholeRun && x.runId ? { runId: x.runId } : { actionId: x._id }),
    });
  },
});
