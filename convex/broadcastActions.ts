"use node";
// Sending broadcasts and list emails through the user's Resend connection.
import { randomUUID } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { caller } from "./lib/actionUser";
import { signLink } from "./lib/crypto";
import { renderBroadcast, personalize, toBlock } from "./lib/lists";
import { formatAddress, textToHtml } from "./lib/mail";
import { explainResendError, ResendError, sendBatch as resendBatch, sendEmail, updateWebhookEvents, webhookUrl, WEBHOOK_EVENTS_VERSION, type OutgoingEmail } from "./lib/resend";
import { withResend } from "./lib/resendAuth";

const site = () => (process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function unsubscribeUrl(contactId: string, broadcastId?: string): Promise<string> {
  return `${site()}/lists/unsubscribe?t=${encodeURIComponent(await signLink("unsubscribe", contactId))}${broadcastId ? `&b=${encodeURIComponent(broadcastId)}` : ""}`;
}

/** Older accounts: subscribe EchoMail's webhook to delivery, open and click events (once). */
export const ensureEvents = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const conn = await ctx.runQuery(internal.users.connectionByUser, { userId });
    if (!conn || (conn.eventsVersion ?? 1) >= WEBHOOK_EVENTS_VERSION) return false;
    try {
      await withResend(ctx, conn._id, (b) => updateWebhookEvents(b, conn.webhookId, webhookUrl(conn.routeId)));
      await ctx.runMutation(internal.users.setEventsVersion, { id: conn._id, version: WEBHOOK_EVENTS_VERSION });
      return true;
    } catch {
      return false; // stats stay empty until it works; sending is unaffected
    }
  },
});

/** Sends the next ≤100 queued recipients in one batch request, then schedules the next batch. */
export const sendBatch = internalAction({
  args: { broadcastId: v.id("broadcasts"), attempt: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const batch = await ctx.runQuery(internal.broadcasts.nextBatch, { broadcastId: a.broadcastId });
    if (!batch) return;
    const { broadcast: b, from, replyTo, connectionId, postalAddress } = batch;
    if (!from || !connectionId) return void (await ctx.runMutation(internal.broadcasts.setFailed, { broadcastId: b._id, error: "The sending address or the Resend connection is gone." }));
    const domain = from.address.split("@")[1];
    const blocks = b.blocks.map(toBlock);
    const live = batch.recipients.filter((r): r is Extract<typeof r, { email: string }> => !("skip" in r));
    const emails: OutgoingEmail[] = [];
    for (const r of live) {
      const vars = { email: r.email, name: r.name, fields: r.fields };
      const unsub = await unsubscribeUrl(r.contactId, b._id);
      const { html, text } = renderBroadcast(blocks, vars, { preheader: b.preheader, unsubscribeUrl: unsub, postalAddress, senderName: from.name ?? from.address });
      emails.push({
        from: formatAddress(from),
        to: [formatAddress({ name: r.name, address: r.email })],
        ...(replyTo ? { reply_to: [replyTo] } : {}),
        subject: personalize(b.subject, vars),
        html,
        text,
        headers: {
          "Message-ID": `<bc-${b._id}-${randomUUID()}@${domain}>`,
          ...(b.rootMessageId ? { References: b.rootMessageId } : {}),
          "List-Unsubscribe": `<${unsub}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          "X-EchoMail-Broadcast": b._id,
        },
      });
    }
    let results: { sendId: Id<"broadcastSends">; resendId?: string; error?: string; skipped?: boolean }[] = batch.recipients.filter((r) => "skip" in r).map((r) => ({ sendId: r.sendId, skipped: true }));
    if (emails.length) {
      try {
        const ids = await withResend(ctx, connectionId, (bearer) => resendBatch(bearer, emails, `echomail-bc-${b._id}-${live[0].sendId}`));
        results = results.concat(live.map((r, i) => (ids[i] ? { sendId: r.sendId, resendId: ids[i] } : { sendId: r.sendId, error: "Resend didn't accept this one." })));
      } catch (e) {
        const attempt = a.attempt ?? 0;
        const retryable = !(e instanceof ResendError) || e.status === 429 || e.status >= 500;
        if (retryable && attempt < 6) {
          await ctx.scheduler.runAfter(2000 * 2 ** attempt, internal.broadcastActions.sendBatch, { broadcastId: b._id, attempt: attempt + 1 });
          return;
        }
        // Stop here; everyone still queued is sent when the broadcast is resumed.
        await ctx.runMutation(internal.broadcasts.setFailed, { broadcastId: b._id, error: explainResendError(e) });
        return;
      }
    }
    const { more } = await ctx.runMutation(internal.broadcasts.markBatch, { broadcastId: b._id, results });
    // Stay under Resend's request rate.
    if (more) await ctx.scheduler.runAfter(600, internal.broadcastActions.sendBatch, { broadcastId: b._id });
  },
});

/** Send test: one email to me (or an address I give), with a real contact's details when there is one. */
export const sendTest = action({
  args: { sessionToken: v.string(), id: v.id("broadcasts"), to: v.string() },
  handler: async (ctx, a): Promise<{ ok: true } | { ok: false; error: string }> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    let t;
    try {
      t = await ctx.runQuery(internal.broadcasts.checkTest, { userId: who.userId, id: a.id });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message.replace(/^.*?Uncaught ConvexError: /s, "").split("\n")[0] : "Can't send a test yet." };
    }
    const to = a.to.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, error: "Enter an address to send the test to." };
    const vars = t.sample ?? { email: to, name: "Alex Morgan", fields: {} };
    const { html, text } = renderBroadcast(t.broadcast.blocks.map(toBlock), vars, { preheader: t.broadcast.preheader, unsubscribeUrl: `${site()}/lists/unsubscribe?t=test`, postalAddress: t.postalAddress, senderName: t.from.name ?? t.from.address });
    try {
      await withResend(ctx, t.connectionId ?? who.connectionId, (b) =>
        sendEmail(b, { from: formatAddress(t.from), to: [to], subject: `[Test] ${personalize(t.broadcast.subject, vars)}`, html, text }, `echomail-bctest-${a.id}-${Date.now()}`),
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});

/** Double opt-in: the "confirm your subscription" email for a signup form. */
export const sendConfirmation = internalAction({
  args: { contactId: v.id("listContacts"), formId: v.id("signupForms") },
  handler: async (ctx, a) => {
    const c = await ctx.runQuery(internal.lists.contactForConfirm, a);
    if (!c) return;
    const link = `${site()}/lists/confirm?t=${encodeURIComponent(await signLink("confirm", c.contactId))}`;
    const text = `Hi${c.name ? ` ${c.name.split(/\s+/)[0]}` : ""},\n\nPlease confirm that you want to get emails from ${c.from.name ?? c.from.address} (${c.list}):\n\n${link}\n\nIf you didn't sign up, ignore this email and you won't hear from us.`;
    const html = textToHtml(text).replace(link, `<a href="${link}" style="display:inline-block;padding:10px 18px;background:#18181b;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Confirm subscription</a>`);
    await withResend(ctx, c.connectionId, (b) =>
      sendEmail(b, { from: formatAddress(c.from), to: [c.email], subject: `Confirm your subscription to ${c.list}`, html, text }, `echomail-confirm-${c.contactId}-${Math.floor(Date.now() / 600_000)}`),
    ).catch(() => undefined);
  },
});
