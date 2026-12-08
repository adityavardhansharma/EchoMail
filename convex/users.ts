// Internal data access for accounts, Resend connections and lockouts.
// Only actions call these; nothing here is reachable from the app directly.
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { emptyCounters, internalMutation } from "./functions";
import { encrypted } from "./schema";
import { WEBHOOK_EVENTS_VERSION } from "./lib/resend";

const kind = v.union(v.literal("oauth"), v.literal("apiKey"));

// ---------- users ----------

export const byUsername = internalQuery({
  args: { username: v.string() },
  handler: (ctx, { username }) =>
    ctx.db.query("users").withIndex("by_username", (q) => q.eq("username", username)).unique(),
});

export const byId = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => ctx.db.get(userId),
});

export const createUser = internalMutation({
  args: {
    username: v.string(),
    passwordHash: v.string(),
    recoveryHashes: v.array(v.string()),
    connection: v.object({
      kind,
      credentials: encrypted,
      scope: v.optional(v.string()),
      webhookId: v.string(),
      routeId: v.string(),
      webhookSecret: encrypted,
    }),
  },
  handler: async (ctx, a) => {
    const taken = await ctx.db.query("users").withIndex("by_username", (q) => q.eq("username", a.username)).unique();
    if (taken) return { ok: false as const, reason: "taken" as const };
    const now = Date.now();
    const userId = await ctx.db.insert("users", { username: a.username, passwordHash: a.passwordHash, createdAt: now });
    await ctx.db.insert("userCounters", { userId, ...emptyCounters(), aliasesOn: 0 });
    await ctx.db.insert("resendConnections", { userId, ...a.connection, status: "ok", connectedAt: now, eventsVersion: WEBHOOK_EVENTS_VERSION });
    for (const codeHash of a.recoveryHashes) await ctx.db.insert("recoveryCodes", { userId, codeHash });
    return { ok: true as const, userId };
  },
});

export const setPassword = internalMutation({
  args: { userId: v.id("users"), passwordHash: v.string() },
  handler: async (ctx, { userId, passwordHash }) => {
    await ctx.db.patch(userId, { passwordHash });
    // A password change signs out every device.
    const all = await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const s of all) await ctx.db.delete(s._id);
    // …and revokes every agent key.
    const now = Date.now();
    for (const k of await ctx.db.query("agentKeys").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
      if (!k.revokedAt) await ctx.db.patch(k._id, { revokedAt: now });
    }
  },
});

// ---------- recovery codes ----------

export const unusedRecoveryCodes = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const all = await ctx.db.query("recoveryCodes").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    return all.filter((c) => c.usedAt === undefined).map((c) => ({ id: c._id, codeHash: c.codeHash }));
  },
});

export const useRecoveryCode = internalMutation({
  args: { id: v.id("recoveryCodes") },
  handler: async (ctx, { id }) => {
    const code = await ctx.db.get(id);
    if (!code || code.usedAt !== undefined) return false;
    await ctx.db.patch(id, { usedAt: Date.now() });
    return true;
  },
});

export const replaceRecoveryCodes = internalMutation({
  args: { userId: v.id("users"), hashes: v.array(v.string()) },
  handler: async (ctx, { userId, hashes }) => {
    const all = await ctx.db.query("recoveryCodes").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const c of all) await ctx.db.delete(c._id);
    for (const codeHash of hashes) await ctx.db.insert("recoveryCodes", { userId, codeHash });
  },
});

// ---------- lockouts ----------

const FREE_FAILURES = 5;
const BASE_LOCK_MS = 60_000;
const MAX_LOCK_MS = 60 * 60_000;
const FORGET_AFTER_MS = 24 * 60 * 60_000;

export const lockedFor = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const a = await ctx.db.query("attempts").withIndex("by_key", (q) => q.eq("key", key)).unique();
    return a ? Math.max(0, a.lockedUntil - Date.now()) : 0;
  },
});

/** Five free failures, then a lock that doubles from 1 minute up to 1 hour. Success clears it. */
export const recordAttempt = internalMutation({
  args: { key: v.string(), ok: v.boolean() },
  handler: async (ctx, { key, ok }) => {
    const now = Date.now();
    const a = await ctx.db.query("attempts").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (ok) {
      if (a) await ctx.db.delete(a._id);
      return 0;
    }
    const failures = a && now - a.lastAt < FORGET_AFTER_MS ? a.failures + 1 : 1;
    const over = failures - FREE_FAILURES;
    const lockMs = over > 0 ? Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (over - 1)) : 0;
    const doc = { key, failures, lastAt: now, lockedUntil: now + lockMs };
    if (a) await ctx.db.patch(a._id, doc);
    else await ctx.db.insert("attempts", doc);
    return lockMs;
  },
});

/** Atomically checks lockout and consumes a try up front so parallel calls cannot race past the limit. */
export const reserveAttempt = internalMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const now = Date.now();
    const a = await ctx.db.query("attempts").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (a && a.lockedUntil > now) return { lockedMs: a.lockedUntil - now, nextLockMs: 0 };
    const failures = a && now - a.lastAt < FORGET_AFTER_MS ? a.failures + 1 : 1;
    const over = failures - FREE_FAILURES;
    const lockMs = over > 0 ? Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (over - 1)) : 0;
    const doc = { key, failures, lastAt: now, lockedUntil: now + lockMs };
    if (a) await ctx.db.patch(a._id, doc);
    else await ctx.db.insert("attempts", doc);
    return { lockedMs: 0, nextLockMs: lockMs };
  },
});

export const isKnownDevice = internalQuery({
  args: { userId: v.id("users"), deviceHash: v.string() },
  handler: async (ctx, { userId, deviceHash }) => {
    const d = await ctx.db
      .query("knownDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceHash", deviceHash))
      .unique();
    return !!d;
  },
});

export const markKnownDevice = internalMutation({
  args: { userId: v.id("users"), deviceHash: v.string() },
  handler: async (ctx, { userId, deviceHash }) => {
    const now = Date.now();
    const d = await ctx.db
      .query("knownDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", userId).eq("deviceHash", deviceHash))
      .unique();
    if (d) await ctx.db.patch(d._id, { lastSeenAt: now });
    else await ctx.db.insert("knownDevices", { userId, deviceHash, lastSeenAt: now });
  },
});

/** Sliding-window counter backed by the attempts table. Returns `{ ok: false }` once `limit` is reached. */
export const consumeRateLimit = internalMutation({
  args: { key: v.string(), limit: v.number(), windowMs: v.number() },
  handler: async (ctx, { key, limit, windowMs }) => {
    const now = Date.now();
    const a = await ctx.db.query("attempts").withIndex("by_key", (q) => q.eq("key", key)).unique();
    const fresh = a && now - a.lastAt < windowMs;
    if (fresh && a.failures >= limit) return { ok: false };
    const failures = fresh ? a.failures + 1 : 1;
    if (a) await ctx.db.patch(a._id, { failures, lastAt: now });
    else await ctx.db.insert("attempts", { key, failures, lastAt: now, lockedUntil: 0 });
    return { ok: true };
  },
});

// ---------- pending connections (signup step 1 → step 2) ----------

export const putPending = internalMutation({
  args: { claimHash: v.string(), kind, credentials: encrypted, scope: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await ctx.db.insert("pendingConnections", { ...a, expiresAt: Date.now() + 30 * 60_000 });
  },
});

export const takePending = internalMutation({
  args: { claimHash: v.string() },
  handler: async (ctx, { claimHash }) => {
    const p = await ctx.db.query("pendingConnections").withIndex("by_claim", (q) => q.eq("claimHash", claimHash)).unique();
    if (!p) return null;
    await ctx.db.delete(p._id);
    return p.expiresAt > Date.now() ? p : null;
  },
});

// ---------- resend connections ----------

export const connectionByUser = internalQuery({
  args: { userId: v.id("users") },
  handler: (ctx, { userId }) => ctx.db.query("resendConnections").withIndex("by_user", (q) => q.eq("userId", userId)).unique(),
});

export const connectionById = internalQuery({
  args: { id: v.id("resendConnections") },
  handler: (ctx, { id }) => ctx.db.get(id),
});

export const connectionByRoute = internalQuery({
  args: { routeId: v.string() },
  handler: (ctx, { routeId }) => ctx.db.query("resendConnections").withIndex("by_route", (q) => q.eq("routeId", routeId)).unique(),
});

/** Which of these route ids already belong to an EchoMail account (duplicate check). */
export const linkedUsernameForRoutes = internalQuery({
  args: { routeIds: v.array(v.string()) },
  handler: async (ctx, { routeIds }) => {
    for (const routeId of routeIds) {
      const c = await ctx.db.query("resendConnections").withIndex("by_route", (q) => q.eq("routeId", routeId)).unique();
      if (c) return (await ctx.db.get(c.userId))?.username ?? null;
    }
    return null;
  },
});

export const setCredentials = internalMutation({
  args: { id: v.id("resendConnections"), kind, credentials: encrypted, scope: v.optional(v.string()) },
  handler: async (ctx, { id, ...rest }) => {
    await ctx.db.patch(id, { ...rest, status: "ok", refreshLeaseUntil: undefined });
  },
});

export const setWebhook = internalMutation({
  args: { id: v.id("resendConnections"), webhookId: v.string(), routeId: v.string(), webhookSecret: encrypted },
  handler: async (ctx, { id, ...rest }) => {
    await ctx.db.patch(id, { ...rest, eventsVersion: WEBHOOK_EVENTS_VERSION });
  },
});

export const setEventsVersion = internalMutation({
  args: { id: v.id("resendConnections"), version: v.number() },
  handler: async (ctx, { id, version }) => {
    await ctx.db.patch(id, { eventsVersion: version });
  },
});

export const markReconnect = internalMutation({
  args: { id: v.id("resendConnections") },
  handler: async (ctx, { id }) => {
    await ctx.db.patch(id, { status: "reconnect", refreshLeaseUntil: undefined });
  },
});

/** Only one refresh may run at a time: Resend revokes the grant if a rotated refresh token is reused. */
export const acquireRefreshLease = internalMutation({
  args: { id: v.id("resendConnections"), ms: v.number() },
  handler: async (ctx, { id, ms }) => {
    const c = await ctx.db.get(id);
    if (!c) return false;
    const now = Date.now();
    if (c.refreshLeaseUntil && c.refreshLeaseUntil > now) return false;
    await ctx.db.patch(id, { refreshLeaseUntil: now + ms });
    return true;
  },
});

// ---------- webhook events ----------

export const recordWebhookEvent = internalMutation({
  args: { connectionId: v.id("resendConnections"), svixId: v.string(), type: v.string(), payload: v.string() },
  handler: async (ctx, a) => {
    const seen = await ctx.db.query("webhookEvents").withIndex("by_svix", (q) => q.eq("svixId", a.svixId)).unique();
    if (seen) return false; // Resend retries; each delivery is stored once.
    // Received-mail payloads only carry metadata, but keep the row small regardless.
    await ctx.db.insert("webhookEvents", { ...a, payload: a.payload.slice(0, 64_000), receivedAt: Date.now() });
    return true;
  },
});

export const setWebhookOutcome = internalMutation({
  args: { svixId: v.string(), outcome: v.string() },
  handler: async (ctx, { svixId, outcome }) => {
    const e = await ctx.db.query("webhookEvents").withIndex("by_svix", (q) => q.eq("svixId", svixId)).unique();
    if (e) await ctx.db.patch(e._id, { outcome });
  },
});

/** Connections that can talk to Resend, for background jobs. */
export const activeConnections = internalQuery({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("resendConnections").collect();
    return all.filter((c) => c.status === "ok").map((c) => ({ id: c._id, userId: c.userId }));
  },
});

// ---------- Phase 4: two-factor sign-in ----------

export const setTotpPending = internalMutation({
  args: { userId: v.id("users"), secret: encrypted },
  handler: async (ctx, { userId, secret }) => {
    await ctx.db.patch(userId, { totpPending: secret });
  },
});

/** The first good code turns the pending secret on. */
export const enableTotp = internalMutation({
  args: { userId: v.id("users"), step: v.number() },
  handler: async (ctx, { userId, step }) => {
    const u = await ctx.db.get(userId);
    if (!u?.totpPending) return false;
    await ctx.db.patch(userId, { totp: u.totpPending, totpPending: undefined, totpLastStep: step, totpEnabledAt: Date.now() });
    return true;
  },
});

export const disableTotp = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await ctx.db.patch(userId, { totp: undefined, totpPending: undefined, totpLastStep: undefined, totpEnabledAt: undefined });
  },
});

/** Records the step a code was used at; refuses a step at or before the last one (no replays). */
export const useTotpStep = internalMutation({
  args: { userId: v.id("users"), step: v.number() },
  handler: async (ctx, { userId, step }) => {
    const u = await ctx.db.get(userId);
    if (!u || (u.totpLastStep ?? -1) >= step) return false;
    await ctx.db.patch(userId, { totpLastStep: step });
    return true;
  },
});

export const putTicket = internalMutation({
  args: { userId: v.id("users"), ticketHash: v.string(), purpose: v.union(v.literal("signin"), v.literal("reset")), device: v.string(), payload: v.optional(encrypted) },
  handler: async (ctx, a) => {
    // One live ticket per user is plenty.
    for (const t of await ctx.db.query("loginTickets").withIndex("by_user", (q) => q.eq("userId", a.userId)).collect()) await ctx.db.delete(t._id);
    await ctx.db.insert("loginTickets", { ...a, device: a.device.slice(0, 120), tries: 0, expiresAt: Date.now() + 10 * 60_000 });
  },
});

/** Counts a try against a ticket. Five wrong codes burn it. */
export const ticketTry = internalMutation({
  args: { ticketHash: v.string() },
  handler: async (ctx, { ticketHash }) => {
    const t = await ctx.db.query("loginTickets").withIndex("by_ticket", (q) => q.eq("ticketHash", ticketHash)).unique();
    if (!t) return null;
    if (t.expiresAt < Date.now() || t.tries >= 5) {
      await ctx.db.delete(t._id);
      return null;
    }
    await ctx.db.patch(t._id, { tries: t.tries + 1 });
    return t;
  },
});

export const dropTicket = internalMutation({
  args: { ticketHash: v.string() },
  handler: async (ctx, { ticketHash }) => {
    const t = await ctx.db.query("loginTickets").withIndex("by_ticket", (q) => q.eq("ticketHash", ticketHash)).unique();
    if (t) await ctx.db.delete(t._id);
  },
});

export const setDeleting = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await ctx.db.patch(userId, { deleting: true });
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(s._id);
  },
});
