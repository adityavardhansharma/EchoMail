import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { decryptJson, verifySvix } from "./lib/crypto";

const http = httpRouter();

/**
 * Resend → EchoMail. Each connected account has its own webhook at /webhooks/resend/<routeId>,
 * so we know which signing secret to check before trusting anything in the body.
 * Phase 0 verifies and stores events; Phase 1 turns email.received into messages.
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

    let type = "unknown";
    try {
      type = String((JSON.parse(body) as { type?: string }).type ?? "unknown");
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    await ctx.runMutation(internal.users.recordWebhookEvent, {
      connectionId: conn._id,
      svixId: req.headers.get("svix-id") as string,
      type,
      payload: body,
    });
    // Acknowledge fast so Resend does not retry; heavy work happens in scheduled actions (Phase 1).
    return new Response(null, { status: 200 });
  }),
});

export default http;
