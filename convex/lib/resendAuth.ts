"use node";
// Gives actions a working Resend bearer token for a connection, refreshing OAuth tokens safely.
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { decryptJson, encryptJson } from "./crypto";
import { refreshTokens, ResendError, takeUsage, type OAuthTokens } from "./resend";

export type StoredCredentials = { kind: "apiKey"; apiKey: string } | ({ kind: "oauth" } & OAuthTokens);

export function oauthClientId(): string {
  const id = process.env.RESEND_OAUTH_CLIENT_ID;
  if (!id) throw new Error("RESEND_OAUTH_CLIENT_ID is not set on this deployment.");
  return id;
}

export function bearerOf(c: StoredCredentials): string {
  return c.kind === "apiKey" ? c.apiKey : c.accessToken;
}

const REFRESH_EARLY_MS = 60_000;
const LEASE_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Returns a valid bearer token, or throws ResendError (and flags the connection) when access is gone. */
export async function bearerForConnection(ctx: ActionCtx, id: Id<"resendConnections">): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const conn = await ctx.runQuery(internal.users.connectionById, { id });
    if (!conn) throw new Error("No Resend connection.");
    if (conn.status === "reconnect") throw new ResendError(401, "reconnect", "Reconnect Resend to continue.");
    const creds = await decryptJson<StoredCredentials>(conn.credentials);
    if (creds.kind === "apiKey") return creds.apiKey;
    if (creds.expiresAt - REFRESH_EARLY_MS > Date.now()) return creds.accessToken;

    // Expired: exactly one action refreshes; others wait and re-read.
    const leased = await ctx.runMutation(internal.users.acquireRefreshLease, { id, ms: LEASE_MS });
    if (!leased) {
      await sleep(1000);
      continue;
    }
    try {
      const fresh = await refreshTokens({ clientId: oauthClientId(), refreshToken: creds.refreshToken });
      await ctx.runMutation(internal.users.setCredentials, {
        id,
        kind: "oauth",
        credentials: await encryptJson({ kind: "oauth", ...fresh }),
        scope: fresh.scope ?? conn.scope,
      });
      return fresh.accessToken;
    } catch (e) {
      if (e instanceof ResendError && e.isAuthFailure) await ctx.runMutation(internal.users.markReconnect, { id });
      throw e;
    }
  }
  throw new Error("Timed out waiting for another refresh of the Resend token.");
}

/** Runs a Resend call; a 401 flips the connection to "reconnect" so the app shows the Reconnect prompt. */
export async function withResend<T>(ctx: ActionCtx, id: Id<"resendConnections">, fn: (bearer: string) => Promise<T>): Promise<T> {
  const bearer = await bearerForConnection(ctx, id);
  let stopped: "daily" | "monthly" | undefined;
  try {
    return await fn(bearer);
  } catch (e) {
    if (e instanceof ResendError && e.status === 401) await ctx.runMutation(internal.users.markReconnect, { id });
    if (e instanceof ResendError && (e.code === "daily_quota_exceeded" || e.code === "monthly_quota_exceeded")) stopped = e.code === "daily_quota_exceeded" ? "daily" : "monthly";
    throw e;
  } finally {
    await storeUsage(ctx, id, bearer, stopped);
  }
}

/** Keep the usage Resend just reported. Never lets bookkeeping break the call it rode on. */
async function storeUsage(ctx: ActionCtx, id: Id<"resendConnections">, bearer: string, stopped?: "daily" | "monthly") {
  const u = takeUsage(bearer);
  if (!u && !stopped) return;
  try {
    await ctx.runMutation(internal.usage.record, { connectionId: id, ...u, stopped });
  } catch {
    /* usage is informational */
  }
}
