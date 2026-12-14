// Thin client for the Resend endpoints Phase 0 needs. Plain fetch, no SDK.
import { readUsage, type UsageReading } from "./usage";

export const RESEND_API = "https://api.resend.com";
/** Tests point this at a local fake with RESEND_API_BASE. */
export const apiBase = (): string => (process.env.RESEND_API_BASE || RESEND_API).replace(/\/$/, "");

/** Webhook events EchoMail subscribes to in every connected account. */
export const WEBHOOK_EVENTS = ["email.received", "domain.updated", "email.delivered", "email.bounced", "email.complained", "email.opened", "email.clicked"] as const;
/** Bumped when WEBHOOK_EVENTS changes, so older connections get their webhook updated once. */
export const WEBHOOK_EVENTS_VERSION = 2;

export class ResendError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** Seconds Resend asked us to wait (429s), when it said. */
    public retryAfter?: number,
  ) {
    super(message);
  }
  /** The credential no longer works: revoked app, deleted key, or a dead refresh token. */
  get isAuthFailure(): boolean {
    return this.status === 401 || this.code === "invalid_grant";
  }
}

async function readError(res: Response): Promise<ResendError> {
  let code = `http_${res.status}`;
  let message = res.statusText || "Request failed";
  try {
    const body = (await res.json()) as { error?: string; error_description?: string; name?: string; message?: string };
    code = body.error ?? body.name ?? code;
    message = body.error_description ?? body.message ?? message;
  } catch {
    /* non-JSON error body */
  }
  const wait = Number(res.headers.get("retry-after") ?? res.headers.get("ratelimit-reset") ?? "");
  return new ResendError(res.status, code, message, Number.isFinite(wait) && wait > 0 ? wait : undefined);
}

export type OAuthTokens = { accessToken: string; refreshToken: string; expiresAt: number; scope?: string };

type TokenResponse = { access_token: string; refresh_token: string; expires_in: number; scope?: string };

async function tokenRequest(body: Record<string, string>): Promise<OAuthTokens> {
  const res = await fetch(`${apiBase()}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(body).toString(),
  });
  if (!res.ok) throw await readError(res);
  const t = (await res.json()) as TokenResponse;
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, scope: t.scope };
}

/** Authorization code + PKCE exchange for a public client (no secret). */
export function exchangeCode(o: { clientId: string; code: string; codeVerifier: string; redirectUri: string }): Promise<OAuthTokens> {
  return tokenRequest({ grant_type: "authorization_code", client_id: o.clientId, code: o.code, code_verifier: o.codeVerifier, redirect_uri: o.redirectUri });
}

/** Refresh tokens rotate on every use; reusing an old one revokes the whole grant. Callers must serialize refreshes. */
export function refreshTokens(o: { clientId: string; refreshToken: string }): Promise<OAuthTokens> {
  return tokenRequest({ grant_type: "refresh_token", client_id: o.clientId, refresh_token: o.refreshToken });
}

export async function revokeGrant(o: { clientId: string; refreshToken: string }): Promise<void> {
  await fetch(`${apiBase()}/oauth/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: o.clientId, token: o.refreshToken, token_type_hint: "refresh_token" }).toString(),
  });
}

/** Usage seen on responses, per credential, until withResend stores it. Later responses overwrite earlier fields. */
const seenUsage = new Map<string, UsageReading>();
export function takeUsage(bearer: string): UsageReading | null {
  const u = seenUsage.get(bearer) ?? null;
  seenUsage.delete(bearer);
  return u;
}

/** What withResend will store for this credential, without taking it. */
export function peekUsage(bearer: string): UsageReading | null {
  return seenUsage.get(bearer) ?? null;
}

export async function resendFetch<T>(bearer: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", Accept: "application/json", ...(init.headers ?? {}) },
  });
  const usage = readUsage(res.headers);
  if (usage && res.ok && (init.method ?? "GET").toUpperCase() === "POST" && /^\/emails(\/batch)?(\?|$)/.test(path)) usage.fromSend = true;
  if (usage) seenUsage.set(bearer, { ...seenUsage.get(bearer), ...Object.fromEntries(Object.entries(usage).filter(([, v]) => v !== undefined)) });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export type Webhook = { id: string; endpoint: string; events?: string[] };

export async function listWebhooks(bearer: string): Promise<Webhook[]> {
  const out = await resendFetch<{ data?: Webhook[] }>(bearer, "/webhooks");
  return out.data ?? [];
}

export async function createWebhook(bearer: string, endpoint: string): Promise<{ id: string; signingSecret: string }> {
  const out = await resendFetch<{ id: string; signing_secret: string }>(bearer, "/webhooks", {
    method: "POST",
    body: JSON.stringify({ endpoint, events: WEBHOOK_EVENTS }),
  });
  return { id: out.id, signingSecret: out.signing_secret };
}

/** Removes EchoMail's webhook from the user's Resend account (account deletion). A missing webhook is fine. */
export async function deleteWebhook(bearer: string, id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/webhooks/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${bearer}` } });
  if (!res.ok && res.status !== 404) throw await readError(res);
}

/** Subscribes an existing webhook to the current event list (Phase 5 adds delivery, open and click events). */
export async function updateWebhookEvents(bearer: string, id: string, endpoint: string): Promise<void> {
  await resendFetch(bearer, `/webhooks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ endpoint, events: WEBHOOK_EVENTS }) });
}

/** Our webhook URL for a route id, on this Convex deployment's HTTP host. */
export function webhookUrl(routeId: string, siteUrl = process.env.CONVEX_SITE_URL): string {
  if (!siteUrl) throw new Error("CONVEX_SITE_URL is not available.");
  return `${siteUrl.replace(/\/$/, "")}/webhooks/resend/${routeId}`;
}

/** Route ids of EchoMail webhooks (on this deployment) found in a Resend account. */
export function echoRouteIds(hooks: Webhook[], siteUrl = process.env.CONVEX_SITE_URL): string[] {
  if (!siteUrl) return [];
  const prefix = `${siteUrl.replace(/\/$/, "")}/webhooks/resend/`;
  return hooks.filter((h) => h.endpoint?.startsWith(prefix)).map((h) => h.endpoint.slice(prefix.length));
}

/** Turns a Resend failure into a sentence for the person in front of the app. */
export function explainResendError(e: unknown): string {
  if (e instanceof ResendError) {
    if (e.status === 401 && e.code !== "invalid_grant") return "Resend did not accept this key. Check it and paste it again.";
    if (e.status === 403) return "This key can only send email. Create a key with full access in Resend and paste it here.";
    if (e.code === "invalid_grant") return "That Resend sign-in expired. Connect again.";
    if (e.code === "daily_quota_exceeded") return "You've reached today's Resend sending limit. It resets at midnight UTC.";
    if (e.code === "monthly_quota_exceeded") return "You've reached this month's Resend limit. Upgrade in Resend or wait for the next cycle.";
    if (e.status === 429) return "Resend is rate limiting requests. Wait a few seconds and try again.";
    return `Resend said: ${e.message}`;
  }
  return e instanceof Error ? e.message : "Something went wrong talking to Resend.";
}

// ---------------- Phase 1: domains, receiving, sending ----------------

export const REGIONS = ["us-east-1", "eu-west-1", "sa-east-1", "ap-northeast-1"] as const;
export type Region = (typeof REGIONS)[number];

export type ResendRecord = { record: string; name: string; type: string; value: string; ttl?: string | number; priority?: number; status: string };
export type ResendDomain = {
  id: string;
  name: string;
  status: string;
  region: string;
  created_at?: string;
  capabilities?: { sending?: string; receiving?: string };
  records?: ResendRecord[];
};

export async function listDomains(bearer: string): Promise<ResendDomain[]> {
  const out = await resendFetch<{ data?: ResendDomain[] }>(bearer, "/domains");
  return out.data ?? [];
}
export function getDomain(bearer: string, id: string): Promise<ResendDomain> {
  return resendFetch<ResendDomain>(bearer, `/domains/${encodeURIComponent(id)}`);
}
export function createDomain(bearer: string, name: string, region: Region): Promise<ResendDomain> {
  return resendFetch<ResendDomain>(bearer, "/domains", {
    method: "POST",
    body: JSON.stringify({ name, region, capabilities: { sending: "enabled", receiving: "enabled" } }),
  });
}
export async function enableReceiving(bearer: string, id: string): Promise<void> {
  await resendFetch(bearer, `/domains/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ capabilities: { sending: "enabled", receiving: "enabled" } }),
  });
}
export async function verifyDomain(bearer: string, id: string): Promise<void> {
  await resendFetch(bearer, `/domains/${encodeURIComponent(id)}/verify`, { method: "POST" });
}

export type ResendAttachmentMeta = {
  id: string;
  filename?: string | null;
  content_type?: string | null;
  content_disposition?: string | null;
  content_id?: string | null;
  size?: number | null;
  download_url?: string;
  expires_at?: string;
};

export type ReceivedEmail = {
  id: string;
  from: string;
  to?: string[] | null;
  cc?: string[] | null;
  bcc?: string[] | null;
  reply_to?: string[] | null;
  received_for?: string[] | null;
  subject?: string | null;
  html?: string | null;
  text?: string | null;
  headers?: Record<string, unknown> | null;
  created_at: string;
  message_id?: string | null;
  authentication?: { spf?: string; dkim?: string; dmarc?: string } | null;
  attachments?: ResendAttachmentMeta[] | null;
};

/** `cid` keeps inline images as attachments we store ourselves, instead of huge data URIs. */
export function getReceivedEmail(bearer: string, id: string): Promise<ReceivedEmail> {
  return resendFetch<ReceivedEmail>(bearer, `/emails/receiving/${encodeURIComponent(id)}?html_format=cid`);
}

export async function listReceivedAttachments(bearer: string, id: string): Promise<ResendAttachmentMeta[]> {
  const out = await resendFetch<{ data?: ResendAttachmentMeta[] }>(bearer, `/emails/receiving/${encodeURIComponent(id)}/attachments?limit=100`);
  return out.data ?? [];
}

export type ReceivedSummary = { id: string; created_at: string; to?: string[] | null; cc?: string[] | null; bcc?: string[] | null };

export async function listReceivedEmails(bearer: string, limit = 50): Promise<ReceivedSummary[]> {
  const out = await resendFetch<{ data?: ReceivedSummary[] }>(bearer, `/emails/receiving?limit=${limit}`);
  return out.data ?? [];
}

/** One page of a Resend list, newest first. `after` is the last id of the previous page. */
export type Page<T> = { data: T[]; hasMore: boolean };

function pageQuery(o: { limit: number; after?: string }): string {
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, o.limit))) });
  if (o.after) q.set("after", o.after);
  return q.toString();
}

export async function listReceivedPage(bearer: string, o: { limit: number; after?: string }): Promise<Page<ReceivedSummary>> {
  const out = await resendFetch<{ data?: ReceivedSummary[]; has_more?: boolean }>(bearer, `/emails/receiving?${pageQuery(o)}`);
  return { data: out.data ?? [], hasMore: !!out.has_more };
}

export type SentSummary = { id: string; from: string; to?: string[] | null; cc?: string[] | null; bcc?: string[] | null; created_at: string; subject?: string | null; message_id?: string | null };

/** Mail sent through the Resend account (from any app on it, not just EchoMail). */
export async function listSentPage(bearer: string, o: { limit: number; after?: string }): Promise<Page<SentSummary>> {
  const out = await resendFetch<{ data?: SentSummary[]; has_more?: boolean }>(bearer, `/emails?${pageQuery(o)}`);
  return { data: out.data ?? [], hasMore: !!out.has_more };
}

/**
 * Asks Resend for the quota headers with reads only: listing one sent email, then one received email if the first
 * response had none. Reads don't count toward the email quota (only sending and receiving do), just the rate limit.
 * Returns whether Resend reported the quota.
 */
export async function readQuota(bearer: string): Promise<boolean> {
  const has = () => {
    const u = peekUsage(bearer);
    return u?.dailyUsed !== undefined || u?.monthlyUsed !== undefined;
  };
  await resendFetch(bearer, "/emails?limit=1");
  if (has()) return true;
  await resendFetch(bearer, "/emails/receiving?limit=1");
  return has();
}

export type SentEmail = SentSummary & { html?: string | null; text?: string | null; reply_to?: string[] | null; headers?: Record<string, unknown> | null };

export function getSentEmail(bearer: string, id: string): Promise<SentEmail> {
  return resendFetch<SentEmail>(bearer, `/emails/${encodeURIComponent(id)}`);
}

export type OutgoingAttachment = { filename: string; content: string; content_type?: string; content_id?: string };

export type OutgoingEmail = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: OutgoingAttachment[];
};

export async function sendEmail(bearer: string, email: OutgoingEmail, idempotencyKey: string): Promise<{ id: string }> {
  return resendFetch<{ id: string }>(bearer, "/emails", {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey.slice(0, 256) },
    body: JSON.stringify(email),
  });
}

/** Up to 100 emails in one request (broadcasts). Returns Resend's ids in the same order. */
export async function sendBatch(bearer: string, emails: OutgoingEmail[], idempotencyKey: string): Promise<string[]> {
  const out = await resendFetch<{ data?: { id: string }[] }>(bearer, "/emails/batch", {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey.slice(0, 256) },
    body: JSON.stringify(emails),
  });
  return (out.data ?? []).map((d) => d.id);
}
