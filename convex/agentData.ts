// Phase 6: the data side of the agent gateway (convex/agent.ts). Everything here is internal: agents never call it
// directly. Keys, usage windows, delegated sessions, thread selection, the activity log and undo.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ruleCondition, threadSnapshot } from "./schema";
import { matchesOperators, parseSearch, type ParsedSearch } from "./lib/searchQuery";
import { ruleMatches } from "./lib/rules";
import { setThreadFields } from "./mail";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const DELEGATED_SESSION_MS = 2 * 60_000;
export const SELECT_PAGE_MAX = 400;

export type AgentScope = Doc<"agentKeys">["scopes"][number];

// ---------- keys ----------

export function keyProblem(k: Doc<"agentKeys"> | null, now = Date.now()): string | null {
  if (!k) return "This agent key isn't valid. Create one in EchoMail › Settings › Agents.";
  if (k.revokedAt) return "This agent key was revoked. Create a new one in EchoMail › Settings › Agents.";
  if (k.expiresAt && k.expiresAt < now) return "This agent key expired. Create a new one in EchoMail › Settings › Agents.";
  return null;
}

export const resolveKey = internalQuery({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }) => {
    const k = await ctx.db.query("agentKeys").withIndex("by_hash", (i) => i.eq("keyHash", keyHash)).unique();
    const problem = keyProblem(k);
    if (problem || !k) return { ok: false as const, error: problem ?? "Invalid key." };
    const user = await ctx.db.get(k.userId);
    if (!user || user.deleting) return { ok: false as const, error: "This account is gone." };
    return {
      ok: true as const,
      keyId: k._id,
      userId: k.userId,
      username: user.username,
      name: k.name,
      scopes: k.scopes,
      sendHoldMinutes: k.sendHoldMinutes,
      sendsPerHour: k.sendsPerHour,
      expiresAt: k.expiresAt ?? null,
    };
  },
});

/**
 * Counts a call (per day) and, when `sends` > 0, takes that many sends from the hourly allowance.
 * Fixed windows: the hour starts at the first send in it and resets once it is over, however busy the key is.
 */
export const useKey = internalMutation({
  args: { keyId: v.id("agentKeys"), sends: v.optional(v.number()) },
  handler: async (ctx, { keyId, sends = 0 }) => {
    const k = await ctx.db.get(keyId);
    if (!k || keyProblem(k)) return { ok: false as const, error: keyProblem(k) ?? "Invalid key." };
    const now = Date.now();
    const day = Math.floor(now / DAY);
    const patch: Partial<Doc<"agentKeys">> = {
      lastUsedAt: now,
      usageDay: day,
      callsToday: k.usageDay === day ? (k.callsToday ?? 0) + 1 : 1,
    };
    if (sends > 0) {
      const inWindow = k.sendWindowStart !== undefined && now - k.sendWindowStart < HOUR;
      const used = inWindow ? (k.sendsInWindow ?? 0) : 0;
      if (used + sends > k.sendsPerHour) {
        await ctx.db.patch(k._id, patch);
        const retryMin = inWindow ? Math.ceil((k.sendWindowStart! + HOUR - now) / 60_000) : 60;
        return {
          ok: false as const,
          error: `This key may send ${k.sendsPerHour} emails an hour and has ${Math.max(0, k.sendsPerHour - used)} left. Try again in ${retryMin} min, or raise the limit in Settings › Agents.`,
        };
      }
      patch.sendWindowStart = inWindow ? k.sendWindowStart : now;
      patch.sendsInWindow = used + sends;
    }
    await ctx.db.patch(k._id, patch);
    return { ok: true as const };
  },
});

/** A session that exists for one gateway call. Its token never leaves the gateway action. */
export const openSession = internalMutation({
  args: { userId: v.id("users"), keyId: v.id("agentKeys"), keyName: v.string(), tokenHash: v.string() },
  handler: async (ctx, a) => {
    const now = Date.now();
    return ctx.db.insert("sessions", {
      userId: a.userId,
      tokenHash: a.tokenHash,
      device: `agent: ${a.keyName}`.slice(0, 120),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + DELEGATED_SESSION_MS,
      agentKeyId: a.keyId,
    });
  },
});

export const closeSession = internalMutation({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, { sessionId }) => {
    if (await ctx.db.get(sessionId)) await ctx.db.delete(sessionId);
  },
});

/** Cron: delegated sessions a crashed call left behind. */
export const sweepSessions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const s of await ctx.db.query("sessions").collect()) {
      if (s.agentKeyId && s.expiresAt < now) {
        await ctx.db.delete(s._id);
        n++;
      }
    }
    for (const c of await ctx.db.query("agentConfirms").collect()) if (c.expiresAt < now) await ctx.db.delete(c._id);
    return n;
  },
});

// ---------- confirm tokens (dry run, then confirm) ----------

export const issueConfirm = internalMutation({
  args: { keyId: v.id("agentKeys"), tokenHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.insert("agentConfirms", { ...a, expiresAt: Date.now() + 10 * 60_000 });
  },
});

/** Single use: true only for an unexpired token issued to this key for this exact selector and action. */
export const takeConfirm = internalMutation({
  args: { keyId: v.id("agentKeys"), tokenHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, a) => {
    const c = await ctx.db.query("agentConfirms").withIndex("by_token", (i) => i.eq("tokenHash", a.tokenHash)).unique();
    if (!c) return false;
    await ctx.db.delete(c._id);
    return c.keyId === a.keyId && c.fingerprint === a.fingerprint && c.expiresAt > Date.now();
  },
});

