import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { decryptJson, verifySvix } from "./lib/crypto";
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

export default http;
