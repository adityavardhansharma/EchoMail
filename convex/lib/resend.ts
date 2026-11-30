// Thin client for the Resend endpoints Phase 0 needs. Plain fetch, no SDK.

export const RESEND_API = "https://api.resend.com";

/** Webhook events EchoMail subscribes to in every connected account. */
export const WEBHOOK_EVENTS = ["email.received", "domain.updated"] as const;

export class ResendError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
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
  return new ResendError(res.status, code, message);
}

export type OAuthTokens = { accessToken: string; refreshToken: string; expiresAt: number; scope?: string };

type TokenResponse = { access_token: string; refresh_token: string; expires_in: number; scope?: string };

async function tokenRequest(body: Record<string, string>): Promise<OAuthTokens> {
  const res = await fetch(`${RESEND_API}/oauth/token`, {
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
  await fetch(`${RESEND_API}/oauth/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: o.clientId, token: o.refreshToken, token_type_hint: "refresh_token" }).toString(),
  });
}

export async function resendFetch<T>(bearer: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${RESEND_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", Accept: "application/json", ...(init.headers ?? {}) },
  });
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
    if (e.status === 429) return "Resend is rate limiting requests. Wait a few seconds and try again.";
    return `Resend said: ${e.message}`;
  }
  return e instanceof Error ? e.message : "Something went wrong talking to Resend.";
}
