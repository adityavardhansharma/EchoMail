import { v } from "convex/values";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import type { Doc } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";

export const SESSION_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

/** Resolves an opaque session token (held only by the desktop app) to its user, or null. */
export async function userFromSession(ctx: QueryCtx, sessionToken: string | null | undefined): Promise<{ user: Doc<"users">; session: Doc<"sessions"> } | null> {
  if (!sessionToken) return null;
  const tokenHash = await sha256Hex(sessionToken);
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  if (!session || session.expiresAt < Date.now()) return null;
  const user = await ctx.db.get(session.userId);
  return user ? { user, session } : null;
}

/** Inserted by actions, which generate the random token (mutations are deterministic). */
export const insertSession = internalMutation({
  args: { userId: v.id("users"), tokenHash: v.string(), device: v.string() },
  handler: async (ctx, a) => {
    const now = Date.now();
    await ctx.db.insert("sessions", { userId: a.userId, tokenHash: a.tokenHash, device: a.device.slice(0, 120), createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_DAYS * DAY });
  },
});

export const revokeAllForUser = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const all = await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const s of all) await ctx.db.delete(s._id);
  },
});

/** Everything the app needs to know about who is signed in. */
export const me = query({
  args: { sessionToken: v.optional(v.string()) },
  handler: async (ctx, { sessionToken }) => {
    const found = await userFromSession(ctx, sessionToken);
    if (!found) return null;
    const conn = await ctx.db
      .query("resendConnections")
      .withIndex("by_user", (q) => q.eq("userId", found.user._id))
      .unique();
    const codes = await ctx.db.query("recoveryCodes").withIndex("by_user", (q) => q.eq("userId", found.user._id)).collect();
    return {
      username: found.user.username,
      resend: conn ? { kind: conn.kind, status: conn.status, connectedAt: conn.connectedAt } : null,
      recoveryCodesLeft: codes.filter((c) => c.usedAt === undefined).length,
      twoFactor: !!found.user.totp,
      userId: found.user._id,
    };
  },
});

/** Sliding expiry: called when the app opens. */
export const touch = mutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const found = await userFromSession(ctx, sessionToken);
    if (!found) return false;
    const now = Date.now();
    // Every query reads the session doc, so writing it re-runs all of them: extend at most every 30 days.
    if (found.session.expiresAt - now < (SESSION_DAYS - 30) * DAY) {
      await ctx.db.patch(found.session._id, { lastSeenAt: now, expiresAt: now + SESSION_DAYS * DAY });
    }
    return true;
  },
});

export const signOut = mutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const found = await userFromSession(ctx, sessionToken);
    if (found) await ctx.db.delete(found.session._id);
  },
});

export const signOutEverywhere = mutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const found = await userFromSession(ctx, sessionToken);
    if (!found) return;
    const all = await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", found.user._id)).collect();
    for (const s of all) await ctx.db.delete(s._id);
  },
});

/** For actions: resolve a token without exposing the session table. */
export const resolve = internalQuery({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const found = await userFromSession(ctx, sessionToken);
    return found ? found.user._id : null;
  },
});
