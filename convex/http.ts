import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { decryptJson, sha256Hex, verifySvix } from "./lib/crypto";
import { toDomainArg } from "./lib/domainState";

const http = httpRouter();

/**
 * Resend → EchoMail. Each connected account has its own webhook at /webhooks/resend/<routeId>,
 * so we know which signing secret to check before trusting anything in the body.
 * Verified events are stored once (by svix id), then email.received is fetched and stored in the
 * background and domain.updated refreshes the domain's record statuses.
 */
http.route({
  pathPrefix: "/webhooks/resend/",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const routeId = new URL(req.url).pathname.split("/").pop() ?? "";
    const conn = routeId ? await ctx.runQuery(internal.users.connectionByRoute, { routeId }) : null;
    if (!conn) return new Response("Unknown webhook", { status: 404 });

    const body = await req.text();
    const secret = await decryptJson<string>(conn.webhookSecret);
    const valid = await verifySvix({
      secret,
      id: req.headers.get("svix-id"),
      timestamp: req.headers.get("svix-timestamp"),
      signature: req.headers.get("svix-signature"),
      body,
    });
    if (!valid) return new Response("Invalid signature", { status: 401 });

    let event: { type?: string; data?: Record<string, unknown> };
    try {
      event = JSON.parse(body) as typeof event;
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    const type = String(event.type ?? "unknown");
    const svixId = req.headers.get("svix-id") as string;
    const isNew = await ctx.runMutation(internal.users.recordWebhookEvent, { connectionId: conn._id, svixId, type, payload: body });
    if (!isNew) return new Response(null, { status: 200 });

    const data = event.data ?? {};
    if (type === "email.received" && typeof data.email_id === "string") {
      // Acknowledge fast so Resend does not retry; fetching the full email happens in the background.
      await ctx.scheduler.runAfter(0, internal.ingest.received, { connectionId: conn._id, emailId: data.email_id, svixId });
    } else if (type === "domain.updated" && typeof data.id === "string" && typeof data.name === "string") {
      await ctx.runMutation(internal.domains.applyWebhook, { userId: conn.userId, domain: toDomainArg(data as Parameters<typeof toDomainArg>[0]) });
    }
    return new Response(null, { status: 200 });
  }),
});

const htmlPage = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#ededef;font:15px system-ui"><div style="text-align:center;padding:24px"><div style="font-size:20px;font-weight:600;margin-bottom:6px">${title}</div><div style="color:#a0a0a8">${text}</div></div>`;
const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const htmlResponse = (ok: boolean, title: string, text: string) =>
  new Response(htmlPage(title, text), {
    status: ok ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
  });

/** Link from the confirmation email: marks an outside mailbox as allowed for alias forwarding. */
http.route({
  path: "/destinations/verify",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    const email = token ? await ctx.runMutation(internal.aliases.verifyDestination, { tokenHash: await sha256Hex(token) }) : null;
    return email
      ? htmlResponse(true, "Mailbox confirmed", `Aliases can now forward to ${escHtml(email)}. You can close this tab.`)
      : htmlResponse(false, "This link doesn't work", "It was already used or has expired. Add the mailbox again in EchoMail.");
  }),
});

/** One-click disable link included in emails forwarded to outside mailboxes. */
http.route({
  path: "/aliases/disable",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    const address = token ? await ctx.runMutation(internal.aliases.disableByToken, { token }) : null;
    return address
      ? htmlResponse(true, "Alias turned off", `${escHtml(address)} is now off. New mail to it will be blocked until you turn it back on in EchoMail.`)
      : htmlResponse(false, "This link doesn't work", "The alias was deleted or the link is invalid.");
  }),
});

export default http;
