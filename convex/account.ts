"use node";
// Public account actions. Each returns { ok: true, ... } or { ok: false, error } with a sentence the app can show as-is.
import { v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { encryptJson, decryptJson, newRecoveryCode, normalizeRecoveryCode, randomBytes, randomToken, sha256Hex } from "./lib/crypto";
import { deleteR2Keys } from "./lib/storage";
import { burnTime, hashSecret, passwordProblem, verifySecret } from "./lib/password";
import { createWebhook, deleteWebhook, echoRouteIds, exchangeCode, explainResendError, listWebhooks, revokeGrant, webhookUrl } from "./lib/resend";
import { bearerForConnection, bearerOf, oauthClientId, type StoredCredentials } from "./lib/resendAuth";
import { base32Encode, otpauthUri, verifyTotp } from "./lib/totp";

const grant = v.union(
  v.object({ kind: v.literal("oauth"), code: v.string(), codeVerifier: v.string(), redirectUri: v.string() }),
  v.object({ kind: v.literal("apiKey"), apiKey: v.string() }),
);
type Grant = typeof grant.type;

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
/** The password (or Resend) was right; a code from the authenticator app finishes the job. */
type NeedsCode = { ok: false; error: string; needsCode: true; ticket: string };

const RECOVERY_CODE_COUNT = 8;

function normalizeUsername(u: string): string {
  return u.trim().toLowerCase();
}
function usernameProblem(u: string): string | null {
  if (u.length < 3 || u.length > 32) return "Use 3 to 32 characters.";
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(u)) return "Use letters, numbers, dots, dashes or underscores, starting with a letter or number.";
  return null;
}

function minutes(ms: number): string {
  const m = Math.ceil(ms / 60_000);
  return m === 1 ? "1 minute" : `${m} minutes`;
}

/** Turns what the app sent (OAuth code or API key) into stored credentials, and proves they work. */
async function credentialsFromGrant(g: Grant): Promise<{ creds: StoredCredentials; bearer: string; hooks: Awaited<ReturnType<typeof listWebhooks>> }> {
  let creds: StoredCredentials;
  if (g.kind === "oauth") {
    const t = await exchangeCode({ clientId: oauthClientId(), code: g.code, codeVerifier: g.codeVerifier, redirectUri: g.redirectUri });
    creds = { kind: "oauth", ...t };
  } else {
    const apiKey = g.apiKey.trim();
    if (!apiKey.startsWith("re_")) throw new Error("Resend API keys start with re_. Check the key and paste it again.");
    creds = { kind: "apiKey", apiKey };
  }
  const bearer = bearerOf(creds);
  // Listing webhooks needs full access, so this also rejects send-only keys.
  const hooks = await listWebhooks(bearer);
  return { creds, bearer, hooks };
}

async function newSession(ctx: ActionCtx, userId: Id<"users">, device: string): Promise<string> {
  const token = randomToken();
  await ctx.runMutation(internal.sessions.insertSession, { userId, tokenHash: await sha256Hex(token), device });
  return token;
}

async function newRecoveryCodes(): Promise<{ codes: string[]; hashes: string[] }> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  const hashes = await Promise.all(codes.map((c) => hashSecret(c)));
  return { codes, hashes };
}

async function lockMessage(ctx: ActionCtx, key: string): Promise<Fail | null> {
  const ms = await ctx.runQuery(internal.users.lockedFor, { key });
  return ms > 0 ? fail(`Too many tries. Try again in ${minutes(ms)}.`) : null;
}

/** Signup step 1: connect Resend. Returns a short-lived claim token for step 2. */
export const connectResend = action({
  args: { grant },
  handler: async (ctx, { grant: g }): Promise<{ ok: true; claimToken: string; kind: "oauth" | "apiKey" } | Fail> => {
    let result;
    try {
      result = await credentialsFromGrant(g);
    } catch (e) {
      return fail(explainResendError(e));
    }
    const linkedAs = await ctx.runQuery(internal.users.linkedUsernameForRoutes, { routeIds: echoRouteIds(result.hooks) });
    if (linkedAs) return fail(`This Resend account is already linked to EchoMail as “${linkedAs}”. Sign in instead.`);
    const claimToken = randomToken();
    await ctx.runMutation(internal.users.putPending, {
      claimHash: await sha256Hex(claimToken),
      kind: result.creds.kind,
      credentials: await encryptJson(result.creds),
      scope: result.creds.kind === "oauth" ? result.creds.scope : undefined,
    });
    return { ok: true, claimToken, kind: result.creds.kind };
  },
});

/** Signup step 2: username + password. Registers the webhook, issues recovery codes and a session. */
export const createAccount = action({
  args: { claimToken: v.string(), username: v.string(), password: v.string(), device: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string; recoveryCodes: string[] } | Fail> => {
    const username = normalizeUsername(a.username);
    const uProblem = usernameProblem(username);
    if (uProblem) return fail(uProblem);
    const pProblem = passwordProblem(a.password);
    if (pProblem) return fail(pProblem);
    if (await ctx.runQuery(internal.users.byUsername, { username })) return fail("That username is taken. Try another.");

    const pending = await ctx.runMutation(internal.users.takePending, { claimHash: await sha256Hex(a.claimToken) });
    if (!pending) return fail("Your Resend connection timed out. Connect Resend again.");
    if (await ctx.runQuery(internal.users.byUsername, { username })) {
      await ctx.runMutation(internal.users.putPending, { claimHash: await sha256Hex(a.claimToken), kind: pending.kind, credentials: pending.credentials, scope: pending.scope });
      return fail("That username is taken. Try another.");
    }
    const creds = await decryptJson<StoredCredentials>(pending.credentials);

    const routeId = randomToken(18);
    let hook;
    try {
      hook = await createWebhook(bearerOf(creds), webhookUrl(routeId));
    } catch (e) {
      return fail(`Could not set up mail delivery in Resend. ${explainResendError(e)}`);
    }

    const [passwordHash, recovery] = await Promise.all([hashSecret(a.password), newRecoveryCodes()]);
    let created;
    try {
      created = await ctx.runMutation(internal.users.createUser, {
        username,
        passwordHash,
        recoveryHashes: recovery.hashes,
        connection: {
          kind: creds.kind,
          credentials: pending.credentials,
          scope: pending.scope,
          webhookId: hook.id,
          routeId,
          webhookSecret: await encryptJson(hook.signingSecret),
        },
      });
    } catch (e) {
      await deleteWebhook(bearerOf(creds), hook.id).catch(() => undefined);
      throw e;
    }
    if (!created.ok) {
      await deleteWebhook(bearerOf(creds), hook.id).catch(() => undefined);
      await ctx.runMutation(internal.users.putPending, { claimHash: await sha256Hex(a.claimToken), kind: pending.kind, credentials: pending.credentials, scope: pending.scope });
      return fail("That username was just taken. Try another.");
    }
    return { ok: true, sessionToken: await newSession(ctx, created.userId, a.device), recoveryCodes: recovery.codes };
  },
});

export const signIn = action({
  args: { username: v.string(), password: v.string(), device: v.string(), deviceId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string } | Fail | NeedsCode> => {
    const username = normalizeUsername(a.username);
    const user = await ctx.runQuery(internal.users.byUsername, { username });
    const deviceHash = a.deviceId ? await sha256Hex(a.deviceId) : null;
    const known = user && deviceHash ? await ctx.runQuery(internal.users.isKnownDevice, { userId: user._id, deviceHash }) : false;
    const key = known ? `signin:${username}:${deviceHash}` : `signin:${username}:unknown`;
    const r = await ctx.runMutation(internal.users.reserveAttempt, { key });
    if (r.lockedMs > 0) return fail(`Too many tries. Try again in ${minutes(r.lockedMs)}.`);
    const good = user ? await verifySecret(a.password, user.passwordHash) : (await burnTime(a.password), false);
    if (!good || !user) {
      return fail(r.nextLockMs > 0 ? `Username or password is wrong. Too many tries, so wait ${minutes(r.nextLockMs)}.` : "Username or password is wrong.");
    }
    await ctx.runMutation(internal.users.recordAttempt, { key, ok: true });
    if (deviceHash) await ctx.runMutation(internal.users.markKnownDevice, { userId: user._id, deviceHash });
    if (user.deleting) return fail("This account is being deleted.");
    if (user.totp) return issueTicket(ctx, user._id, "signin", a.device);
    return { ok: true, sessionToken: await newSession(ctx, user._id, a.device) };
  },
});

async function issueTicket(ctx: ActionCtx, userId: Id<"users">, purpose: "signin" | "reset", device: string, payload?: unknown): Promise<NeedsCode> {
  const ticket = randomToken();
  await ctx.runMutation(internal.users.putTicket, { userId, ticketHash: await sha256Hex(ticket), purpose, device, ...(payload ? { payload: await encryptJson(payload) } : {}) });
  return { ok: false, needsCode: true, ticket, error: "Enter the 6-digit code from your authenticator app." };
}

/** A TOTP code, or one of the recovery codes (used up) when the phone is gone. */
async function secondFactorOk(ctx: ActionCtx, userId: Id<"users">, code: string): Promise<boolean> {
  const user = await ctx.runQuery(internal.users.byId, { userId });
  if (!user?.totp) return true;
  if (/^\s*\d{3}\s?\d{3}\s*$/.test(code)) {
    const secret = await decryptJson<string>(user.totp);
    const step = await verifyTotp(secret, code, Date.now(), user.totpLastStep ?? -1);
    return step !== null && (await ctx.runMutation(internal.users.useTotpStep, { userId, step }));
  }
  const normalized = normalizeRecoveryCode(code);
  for (const c of await ctx.runQuery(internal.users.unusedRecoveryCodes, { userId })) {
    if (await verifySecret(normalized, c.codeHash)) return ctx.runMutation(internal.users.useRecoveryCode, { id: c.id });
  }
  return false;
}

type ResetPayload = { passwordHash: string; creds?: StoredCredentials; scope?: string };

/** Second step of sign in, or of a Resend-based reset, for accounts with two-factor sign-in. */
export const completeWithCode = action({
  args: { ticket: v.string(), code: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string } | Fail> => {
    const ticketHash = await sha256Hex(a.ticket);
    const t = await ctx.runMutation(internal.users.ticketTry, { ticketHash });
    if (!t) return fail("That sign-in timed out or had too many wrong codes. Start again.");
    if (!(await secondFactorOk(ctx, t.userId, a.code))) return fail(t.tries >= 4 ? "That code is wrong. One more wrong code and you'll start again." : "That code is wrong or was already used.");
    await ctx.runMutation(internal.users.dropTicket, { ticketHash });
    if (t.purpose === "reset" && t.payload) {
      const p = await decryptJson<ResetPayload>(t.payload);
      await ctx.runMutation(internal.users.setPassword, { userId: t.userId, passwordHash: p.passwordHash });
      const conn = await ctx.runQuery(internal.users.connectionByUser, { userId: t.userId });
      if (conn && p.creds) await ctx.runMutation(internal.users.setCredentials, { id: conn._id, kind: p.creds.kind, credentials: await encryptJson(p.creds), scope: p.scope });
    }
    return { ok: true, sessionToken: await newSession(ctx, t.userId, t.device) };
  },
});

export const resetWithRecoveryCode = action({
  args: { username: v.string(), code: v.string(), newPassword: v.string(), device: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string; codesLeft: number } | Fail> => {
    const username = normalizeUsername(a.username);
    const pProblem = passwordProblem(a.newPassword);
    if (pProblem) return fail(pProblem);
    const key = `reset-code:${username}`;
    const r = await ctx.runMutation(internal.users.reserveAttempt, { key });
    if (r.lockedMs > 0) return fail(`Too many tries. Try again in ${minutes(r.lockedMs)}.`);

    const user = await ctx.runQuery(internal.users.byUsername, { username });
    const code = normalizeRecoveryCode(a.code);
    let matched: Id<"recoveryCodes"> | null = null;
    let left = 0;
    if (user) {
      const unused = await ctx.runQuery(internal.users.unusedRecoveryCodes, { userId: user._id });
      left = unused.length;
      for (const c of unused) {
        if (await verifySecret(code, c.codeHash)) {
          matched = c.id;
          break;
        }
      }
    } else {
      await burnTime(code);
    }
    const ok = !!matched && (await ctx.runMutation(internal.users.useRecoveryCode, { id: matched }));
    if (ok) await ctx.runMutation(internal.users.recordAttempt, { key, ok: true });
    if (!ok || !user) return fail("That code doesn't match this username, or it was already used.");
    if (user.deleting) return fail("This account is being deleted.");

    await ctx.runMutation(internal.users.setPassword, { userId: user._id, passwordHash: await hashSecret(a.newPassword) });
    return { ok: true, sessionToken: await newSession(ctx, user._id, a.device), codesLeft: left - 1 };
  },
});

/** Forgot password: prove you control the same Resend account by finding our webhook in it. */
export const resetWithResend = action({
  args: { username: v.string(), grant, newPassword: v.string(), device: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string } | Fail | NeedsCode> => {
    const username = normalizeUsername(a.username);
    const pProblem = passwordProblem(a.newPassword);
    if (pProblem) return fail(pProblem);
    const key = `reset-resend:${username}`;
    const r = await ctx.runMutation(internal.users.reserveAttempt, { key });
    if (r.lockedMs > 0) return fail(`Too many tries. Try again in ${minutes(r.lockedMs)}.`);

    const user = await ctx.runQuery(internal.users.byUsername, { username });
    const conn = user ? await ctx.runQuery(internal.users.connectionByUser, { userId: user._id }) : null;
    let result;
    try {
      result = await credentialsFromGrant(a.grant);
    } catch (e) {
      return fail(explainResendError(e));
    }
    const same = !!conn && result.hooks.some((h) => h.id === conn.webhookId);
    if (same) await ctx.runMutation(internal.users.recordAttempt, { key, ok: true });
    if (!same || !user || !conn) return fail(`This Resend account isn't the one linked to “${username}”.`);
    if (user.deleting) return fail("This account is being deleted.");
    if (user.totp) {
      // Resend proves who you are, but two-factor accounts still need the code before anything changes.
      const payload: ResetPayload = { passwordHash: await hashSecret(a.newPassword), creds: result.creds, scope: result.creds.kind === "oauth" ? result.creds.scope : undefined };
      return issueTicket(ctx, user._id, "reset", a.device, payload);
    }

    await ctx.runMutation(internal.users.setPassword, { userId: user._id, passwordHash: await hashSecret(a.newPassword) });
    await ctx.runMutation(internal.users.setCredentials, {
      id: conn._id,
      kind: result.creds.kind,
      credentials: await encryptJson(result.creds),
      scope: result.creds.kind === "oauth" ? result.creds.scope : undefined,
    });
    return { ok: true, sessionToken: await newSession(ctx, user._id, a.device) };
  },
});

/** After access was revoked in Resend: connect again without losing any mail. */
export const reconnectResend = action({
  args: { sessionToken: v.string(), grant },
  handler: async (ctx, a): Promise<{ ok: true } | Fail> => {
    const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken: a.sessionToken });
    if (!userId) return fail("You're signed out. Sign in again.");
    const conn = await ctx.runQuery(internal.users.connectionByUser, { userId });
    if (!conn) return fail("No Resend connection to repair.");
    let result;
    try {
      result = await credentialsFromGrant(a.grant);
    } catch (e) {
      return fail(explainResendError(e));
    }
    const ours = result.hooks.some((h) => h.id === conn.webhookId);
    if (!ours) {
      const otherOwner = await ctx.runQuery(internal.users.linkedUsernameForRoutes, { routeIds: echoRouteIds(result.hooks) });
      if (otherOwner) return fail(`This Resend account is linked to another EchoMail user (“${otherOwner}”).`);
      // Same person, but our webhook was deleted (or this is a new Resend account): register it again.
      const routeId = randomToken(18);
      try {
        const hook = await createWebhook(result.bearer, webhookUrl(routeId));
        await ctx.runMutation(internal.users.setWebhook, { id: conn._id, webhookId: hook.id, routeId, webhookSecret: await encryptJson(hook.signingSecret) });
      } catch (e) {
        return fail(`Could not set up mail delivery in Resend. ${explainResendError(e)}`);
      }
    }
    await ctx.runMutation(internal.users.setCredentials, {
      id: conn._id,
      kind: result.creds.kind,
      credentials: await encryptJson(result.creds),
      scope: result.creds.kind === "oauth" ? result.creds.scope : undefined,
    });
    return { ok: true };
  },
});

async function guarded(ctx: ActionCtx, userId: Id<"users">, check: () => Promise<boolean>): Promise<boolean | Fail> {
  const key = `acct:${userId}`;
  const r = await ctx.runMutation(internal.users.reserveAttempt, { key });
  if (r.lockedMs > 0) return fail(`Too many tries. Try again in ${minutes(r.lockedMs)}.`);
  const ok = await check();
  if (ok) await ctx.runMutation(internal.users.recordAttempt, { key, ok: true });
  return ok;
}

export const regenerateRecoveryCodes = action({
  args: { sessionToken: v.string(), password: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; recoveryCodes: string[] } | Fail> => {
    const r = await userWithPassword(ctx, a.sessionToken, a.password);
    if ("error" in r) return fail(r.error);
    const recovery = await newRecoveryCodes();
    await ctx.runMutation(internal.users.replaceRecoveryCodes, { userId: r.user._id, hashes: recovery.hashes });
    return { ok: true, recoveryCodes: recovery.codes };
  },
});

export const changePassword = action({
  args: { sessionToken: v.string(), currentPassword: v.string(), newPassword: v.string(), device: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; sessionToken: string } | Fail> => {
    const pProblem = passwordProblem(a.newPassword);
    if (pProblem) return fail(pProblem);
    const r = await userWithPassword(ctx, a.sessionToken, a.currentPassword);
    if ("error" in r) return fail(r.error === "That password is wrong." ? "Your current password is wrong." : r.error);
    await ctx.runMutation(internal.users.setPassword, { userId: r.user._id, passwordHash: await hashSecret(a.newPassword) });
    return { ok: true, sessionToken: await newSession(ctx, r.user._id, a.device) };
  },
});

// ---------- Phase 4: two-factor setup and account deletion ----------

async function userWithPassword(ctx: ActionCtx, sessionToken: string, password: string): Promise<{ error: string } | { user: Doc<"users"> }> {
  const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken });
  if (!userId) return { error: "You're signed out. Sign in again." };
  const user = await ctx.runQuery(internal.users.byId, { userId });
  if (!user) return { error: "That password is wrong." };
  const g = await guarded(ctx, userId, () => verifySecret(password, user.passwordHash));
  if (typeof g !== "boolean") return { error: g.error };
  if (!g) return { error: "That password is wrong." };
  return { user };
}

/** Starts two-factor setup: a new secret the app shows as a key and an otpauth link. Not on until the first code. */
export const beginTwoFactor = action({
  args: { sessionToken: v.string(), password: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; secret: string; uri: string } | Fail> => {
    const r = await userWithPassword(ctx, a.sessionToken, a.password);
    if ("error" in r) return fail(r.error);
    if (r.user.totp) return fail("Two-factor sign-in is already on.");
    const secret = base32Encode(randomBytes(20));
    await ctx.runMutation(internal.users.setTotpPending, { userId: r.user._id, secret: await encryptJson(secret) });
    return { ok: true, secret, uri: otpauthUri({ secret, account: r.user.username }) };
  },
});

export const confirmTwoFactor = action({
  args: { sessionToken: v.string(), code: v.string() },
  handler: async (ctx, a): Promise<{ ok: true } | Fail> => {
    const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken: a.sessionToken });
    if (!userId) return fail("You're signed out. Sign in again.");
    const user = await ctx.runQuery(internal.users.byId, { userId });
    if (!user?.totpPending) return fail("Start the setup again.");
    let step: number | null = null;
    const g = await guarded(ctx, userId, async () => {
      step = await verifyTotp(await decryptJson<string>(user.totpPending!), a.code, Date.now(), user.totpLastStep ?? -1);
      return step !== null;
    });
    if (typeof g !== "boolean") return g;
    if (!g || step === null) return fail("That code doesn't match. Check the time on your phone and try the next code.");
    await ctx.runMutation(internal.users.enableTotp, { userId, step });
    return { ok: true };
  },
});

export const disableTwoFactor = action({
  args: { sessionToken: v.string(), password: v.string(), code: v.string() },
  handler: async (ctx, a): Promise<{ ok: true } | Fail> => {
    const r = await userWithPassword(ctx, a.sessionToken, a.password);
    if ("error" in r) return fail(r.error);
    if (!r.user.totp) return { ok: true };
    const g = await guarded(ctx, r.user._id, () => secondFactorOk(ctx, r.user._id, a.code));
    if (typeof g !== "boolean") return g;
    if (!g) return fail("That code is wrong or was already used.");
    await ctx.runMutation(internal.users.disableTotp, { userId: r.user._id });
    return { ok: true };
  },
});

/**
 * Deletes the account for good: every mail, file and setting in Convex and R2, EchoMail's webhook in Resend,
 * and the stored Resend credentials (OAuth grants are revoked). Needs the password, and the code when 2FA is on.
 */
export const deleteAccount = action({
  args: { sessionToken: v.string(), password: v.string(), code: v.optional(v.string()), confirm: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; removed: number } | Fail> => {
    const r = await userWithPassword(ctx, a.sessionToken, a.password);
    if ("error" in r) return fail(r.error);
    const user = r.user;
    if (a.confirm.trim().toLowerCase() !== user.username) return fail(`Type your username, ${user.username}, to confirm.`);
    if (user.totp) {
      const g = await guarded(ctx, user._id, () => secondFactorOk(ctx, user._id, a.code ?? ""));
      if (typeof g !== "boolean") return g;
      if (!g) return fail("Enter the code from your authenticator app.");
    }
    await ctx.runMutation(internal.users.setDeleting, { userId: user._id });

    // Resend first, while the credentials still exist. Failures here don't stop the deletion.
    const conn = await ctx.runQuery(internal.users.connectionByUser, { userId: user._id });
    if (conn) {
      try {
        const bearer = await bearerForConnection(ctx, conn._id);
        await deleteWebhook(bearer, conn.webhookId);
      } catch {
        /* access already revoked, or the webhook is gone */
      }
      try {
        const creds = await decryptJson<StoredCredentials>(conn.credentials);
        if (creds.kind === "oauth") await revokeGrant({ clientId: oauthClientId(), refreshToken: creds.refreshToken });
      } catch {
        /* nothing left to revoke */
      }
    }
    let removed = 0;
    for (let i = 0; i < 2000; i++) {
      const step = await ctx.runMutation(internal.purge.chunk, { userId: user._id });
      removed += step.removed;
      if (step.keys.length) await deleteR2Keys(step.keys);
      if (step.done) break;
    }
    return { ok: true, removed };
  },
});
