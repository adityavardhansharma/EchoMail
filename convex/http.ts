import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { decryptJson, sha256Hex, verifyLink, verifySvix } from "./lib/crypto";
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
    } else if (/^email\.(delivered|opened|clicked|bounced|complained)$/.test(type) && typeof data.email_id === "string") {
      // Broadcast stats. Events for ordinary mail find no broadcast and are ignored.
      const bounce = data.bounce as { type?: string } | undefined;
      const at = Date.parse(String((event as { created_at?: string }).created_at ?? "")) || Date.now();
      const isBroadcast = await ctx.runMutation(internal.broadcasts.applyEvent, { resendId: data.email_id, type, at, transient: /transient|temporary|soft/i.test(bounce?.type ?? "") });
      // Ordinary sent mail: delivered, bounced or complained (never opens or clicks).
      if (!isBroadcast && /^email\.(delivered|bounced|complained)$/.test(type)) {
        const b = data.bounce as { type?: unknown; subType?: unknown; message?: unknown } | undefined;
        const str = (x: unknown) => (typeof x === "string" ? x : undefined);
        await ctx.runMutation(internal.delivery.apply, { resendId: data.email_id, type, at, bounce: b ? { type: str(b.type), subType: str(b.subType), message: str(b.message) } : undefined });
      }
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

const confirmActionPage = (title: string, detail: string, actionPath: string, buttonLabel: string, token: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escHtml(title)}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#ededef;font:15px system-ui"><form method="post" action="${actionPath}" style="text-align:center;padding:24px;max-width:420px"><div style="font-size:20px;font-weight:600;margin-bottom:6px">${escHtml(title)}</div><div style="color:#a0a0a8;margin-bottom:16px">${escHtml(detail)}</div><input type="hidden" name="token" value="${escHtml(token)}"><button style="padding:10px 18px;border:0;border-radius:8px;background:#ededef;color:#0b0b0c;font:inherit;font-weight:600;cursor:pointer">${escHtml(buttonLabel)}</button></form>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
      },
    },
  );

/** Link from the confirmation email: marks an outside mailbox as allowed for alias forwarding. */
http.route({
  path: "/destinations/verify",
  method: "GET",
  handler: httpAction(async (_ctx, req) => {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    if (!token) return htmlResponse(false, "This link doesn't work", "It was already used or has expired. Add the mailbox again in EchoMail.");
    return confirmActionPage("Confirm this mailbox?", "Aliases will be allowed to forward mail to this address.", "/destinations/verify", "Confirm mailbox", token);
  }),
});

http.route({
  path: "/destinations/verify",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const token = new URLSearchParams(await req.text()).get("token") ?? "";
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
  handler: httpAction(async (_ctx, req) => {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    if (!token) return htmlResponse(false, "This link doesn't work", "The alias was deleted or the link is invalid.");
    return confirmActionPage("Turn off this alias?", "New mail to this alias will be blocked until you turn it back on in EchoMail.", "/aliases/disable", "Turn off alias", token);
  }),
});

http.route({
  path: "/aliases/disable",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const token = new URLSearchParams(await req.text()).get("token") ?? "";
    const address = token ? await ctx.runMutation(internal.aliases.disableByToken, { token }) : null;
    return address
      ? htmlResponse(true, "Alias turned off", `${escHtml(address)} is now off. New mail to it will be blocked until you turn it back on in EchoMail.`)
      : htmlResponse(false, "This link doesn't work", "The alias was deleted or the link is invalid.");
  }),
});

// ---------------- Phase 5: lists ----------------

const formPage = (o: { title: string; list: string; publicId: string; note?: string }) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escHtml(o.title)}</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#f4f4f5;color:#18181b;font:15px system-ui"><form method="post" action="/forms/${encodeURIComponent(o.publicId)}" style="background:#fff;padding:28px;border-radius:14px;width:min(360px,90vw);display:flex;flex-direction:column;gap:12px;box-shadow:0 1px 2px #0001"><div style="font-size:20px;font-weight:600">${escHtml(o.title)}</div><div style="color:#6b6b73;font-size:13px">Get emails from ${escHtml(o.list)}.</div>${o.note ? `<div style="color:#b42318;font-size:13px">${escHtml(o.note)}</div>` : ""}<input name="name" placeholder="Name" style="padding:10px;border:1px solid #d4d4d8;border-radius:8px;font:inherit"><input name="email" type="email" required placeholder="you@example.com" style="padding:10px;border:1px solid #d4d4d8;border-radius:8px;font:inherit"><input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true"><button style="padding:10px;border:0;border-radius:8px;background:#18181b;color:#fff;font:inherit;font-weight:600;cursor:pointer">Subscribe</button></form>`;

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };

/** Hosted signup page for a form (the snippet can also post here from the user's own site). */
http.route({
  pathPrefix: "/forms/",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const publicId = new URL(req.url).pathname.split("/").pop() ?? "";
    const f = publicId ? await ctx.runQuery(internal.lists.formByPublicId, { publicId }) : null;
    if (!f) return htmlResponse(false, "This form is gone", "The signup form was removed.");
    return new Response(formPage({ title: f.name, list: f.list, publicId }), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" },
    });
  }),
});

http.route({ pathPrefix: "/forms/", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: cors })) });

/** A signup: form-encoded from a plain HTML form, or JSON from a script. Honeypot field `website` must stay empty. */
http.route({
  pathPrefix: "/forms/",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const publicId = new URL(req.url).pathname.split("/").pop() ?? "";
    const isJson = (req.headers.get("content-type") ?? "").includes("application/json");
    let data: Record<string, string> = {};
    try {
      const raw = await req.text();
      if (raw.length > 20_000) throw new Error("too large");
      data = isJson ? (JSON.parse(raw) as Record<string, string>) : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      return new Response(JSON.stringify({ ok: false, error: "Bad request." }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const reply = (ok: boolean, status: number, message: string, successUrl?: string | null) => {
      if (isJson) return new Response(JSON.stringify(ok ? { ok, message } : { ok, error: message }), { status, headers: { ...cors, "Content-Type": "application/json" } });
      if (ok && successUrl) return new Response(null, { status: 303, headers: { Location: successUrl } });
      return htmlResponse(ok, ok ? "Thanks!" : "That didn't work", message);
    };
    // Bots fill every field; people never see this one.
    if (String(data.website ?? "").trim()) return reply(true, 200, "Thanks for subscribing.");
    const fields: Record<string, string> = {};
    for (const [k, val] of Object.entries(data)) if (!["email", "name", "website"].includes(k) && typeof val === "string") fields[k.slice(0, 40)] = val.slice(0, 500);
    const ip = clientIp(req);
    const visitor = ip ? await sha256Hex(ip) : "unknown";
    const r = await ctx.runMutation(internal.lists.submit, { publicId, email: String(data.email ?? ""), name: data.name ? String(data.name).slice(0, 120) : undefined, fields, visitor: visitor.slice(0, 24) });
    if (!r.ok) return reply(false, r.status, r.error);
    return reply(true, 200, r.confirm ? "Check your inbox and confirm your subscription." : "You're subscribed.", r.successUrl);
  }),
});

/**
 * The visitor's IP, only from a header the operator has verified their platform sets (CLIENT_IP_HEADER, e.g.
 * cf-connecting-ip behind Cloudflare). Clients can write any forwarding header themselves, so without that setting
 * none is trusted and callers fall back to limits that don't depend on the IP.
 */
function clientIp(req: Request): string | null {
  const name = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!name) return null;
  // A proxy appends the address it saw, so with x-forwarded-for only the last hop is the platform's.
  const parts = (req.headers.get(name) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1]?.slice(0, 64) || null;
}

/** Double opt-in link. */
http.route({
  path: "/lists/confirm",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const contactId = await verifyLink("confirm", new URL(req.url).searchParams.get("t") ?? "");
    const r = contactId ? await ctx.runMutation(internal.lists.confirmContact, { contactId }) : null;
    if (!r) return htmlResponse(false, "This link doesn't work", "It may be incomplete. Sign up again to get a new one.");
    if (r.status !== "subscribed") return htmlResponse(false, "Can't subscribe this address", "Mail to it bounced or was reported, so it stays off the list.");
    return htmlResponse(true, "You're subscribed", `${escHtml(r.email)} will get emails from ${escHtml(r.list)}. You can unsubscribe from any of them.`);
  }),
});

const unsubscribePage = (token: string, b: string | null) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribe</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#ededef;font:15px system-ui"><form method="post" style="text-align:center;padding:24px"><div style="font-size:20px;font-weight:600;margin-bottom:6px">Unsubscribe?</div><div style="color:#a0a0a8;margin-bottom:16px">You won't get these emails anymore.</div><input type="hidden" name="t" value="${escHtml(token)}">${b ? `<input type="hidden" name="b" value="${escHtml(b)}">` : ""}<button style="padding:10px 18px;border:0;border-radius:8px;background:#ededef;color:#0b0b0c;font:inherit;font-weight:600;cursor:pointer">Unsubscribe</button></form>`;

/** The link in every broadcast footer: a page with one button, so link scanners don't unsubscribe people. */
http.route({
  path: "/lists/unsubscribe",
  method: "GET",
  handler: httpAction(async (_ctx, req) => {
    const u = new URL(req.url);
    const token = u.searchParams.get("t") ?? "";
    if (token === "test") return htmlResponse(true, "This was a test", "In the real email this link unsubscribes the reader.");
    if (!(await verifyLink("unsubscribe", token))) return htmlResponse(false, "This link doesn't work", "It may be incomplete. Reply to the email and ask to be removed.");
    return new Response(unsubscribePage(token, u.searchParams.get("b")), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" },
    });
  }),
});

/** The button on that page, and RFC 8058 one-click unsubscribe from mail apps (same URL, POST). */
http.route({
  path: "/lists/unsubscribe",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const u = new URL(req.url);
    const form = new URLSearchParams(await req.text().catch(() => ""));
    const token = form.get("t") ?? u.searchParams.get("t") ?? "";
    const contactId = await verifyLink("unsubscribe", token);
    const r = contactId ? await ctx.runMutation(internal.lists.unsubscribeContact, { contactId, broadcastId: form.get("b") ?? u.searchParams.get("b") ?? undefined }) : null;
    if (!r) return htmlResponse(false, "This link doesn't work", "It may be incomplete. Reply to the email and ask to be removed.");
    return htmlResponse(true, "You're unsubscribed", `${escHtml(r.email)} won't get emails from ${escHtml(r.list)} anymore.`);
  }),
});

export default http;
