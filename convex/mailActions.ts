"use node";
// Actions that send on the user's behalf from a message: rule forwards, one-click unsubscribe, invite answers.
import { randomUUID } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { caller } from "./lib/actionUser";
import { buildReply, type Partstat } from "./lib/ics";
import { orgDomain } from "./lib/inboundSignals";
import { domainOf, forwardBlock, formatAddress, parseAddress } from "./lib/mail";
import { explainResendError, sendEmail, type OutgoingAttachment, type OutgoingEmail } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { BlockedUrl, safeFetch } from "./lib/safeFetch";
import { base64FromBytes, getBlobBytes } from "./lib/storage";

type Fail = { ok: false; error: string };

async function sendFrom(ctx: ActionCtx, userId: Id<"users">, email: Omit<OutgoingEmail, "headers"> & { headers?: Record<string, string> }, key: string) {
  const conn = await ctx.runQuery(internal.users.connectionByUser, { userId });
  if (!conn) throw new Error("No Resend connection.");
  const domain = parseAddress(email.from)?.address.split("@")[1] ?? "echomail.invalid";
  return withResend(ctx, conn._id, (b) => sendEmail(b, { ...email, headers: { "Message-ID": `<${randomUUID()}@${domain}>`, ...(email.headers ?? {}) } }, key));
}

/** A rule's "forward to": sent from the address that received it, with the original files. */
export const forwardByRule = internalAction({
  args: { messageId: v.id("messages"), to: v.array(v.string()) },
  handler: async (ctx, a) => {
    const info = await ctx.runQuery(internal.fileData.messageForAction, { messageId: a.messageId });
    if (!info?.from) return "no sendable address";
    const m = info.message;
    const withBlob = info.attachments.filter((at): at is typeof at & { blob: NonNullable<typeof at.blob> } => !!at.blob);
    const loaded = await Promise.all(withBlob.map(async (at) => ({ at, bytes: await getBlobBytes(ctx, at.blob) })));
    const attachments: OutgoingAttachment[] = [];
    let totalBytes = 0;
    for (const { at, bytes } of loaded) {
      if (totalBytes + bytes.length > 28 * 1024 * 1024) continue;
      totalBytes += bytes.length;
      attachments.push({ filename: at.filename, content: base64FromBytes(bytes), content_type: at.contentType });
    }
    const text = `${forwardBlock({ from: m.from, to: m.to, date: m.date, subject: m.subject, text: m.text ?? m.snippet })}\n`;
    for (const to of a.to) {
      try {
        await sendFrom(
          ctx,
          m.userId,
          {
            from: formatAddress({ name: info.from.displayName ?? undefined, address: info.from.address }),
            to: [to],
            subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
            text,
            html: `<pre style="font:14px/1.5 system-ui,sans-serif;white-space:pre-wrap">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`,
            ...(attachments.length ? { attachments } : {}),
          },
          `echomail-rule-${m._id}-${to}`,
        );
      } catch {
        /* a failing forward never blocks the inbox */
      }
    }
    return "forwarded";
  },
});

/** One click: RFC 8058 POST when offered, else an email to the list's mailto, else hand back the page to open. */
export const unsubscribe = action({
  args: { sessionToken: v.string(), messageId: v.id("messages"), confirmed: v.optional(v.boolean()) },
  handler: async (
    ctx,
    a,
  ): Promise<{ ok: true; how: "one-click" } | { ok: true; how: "email"; to: string } | { ok: true; how: "open"; url: string } | { ok: true; how: "confirm"; to: string } | Fail> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    const info = await ctx.runQuery(internal.fileData.messageForAction, { messageId: a.messageId, userId: who.userId });
    const u = info?.message.unsubscribe;
    if (!info || !u) return { ok: false, error: "This sender didn't include an unsubscribe link." };
    try {
      if (u.http && u.oneClick) {
        try {
          const res = await safeFetch(u.http, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "List-Unsubscribe=One-Click",
            maxRedirects: 3,
            timeoutMs: 10_000,
          });
          if (!res.ok) throw new Error(`The sender's server answered ${res.status}.`);
          await ctx.runMutation(internal.fileData.markUnsubscribed, { messageId: a.messageId });
          return { ok: true, how: "one-click" };
        } catch (e) {
          if (e instanceof BlockedUrl) {
            return { ok: false, error: "This sender's unsubscribe link isn't allowed. Open it in your browser instead." };
          }
          throw e;
        }
      }
      if (u.mailto && info.from) {
        const rawMailto = u.mailto.replace(/^mailto:/i, "").split("?")[0];
        let decoded: string;
        try {
          decoded = decodeURIComponent(rawMailto).trim();
        } catch {
          return { ok: false, error: "This unsubscribe address looks wrong." };
        }
        const to = parseAddress(decoded);
        if (!to || /[,;\s]/.test(decoded)) return { ok: false, error: "This unsubscribe address looks wrong." };
        const sameOrg = orgDomain(domainOf(to.address)) === orgDomain(domainOf(info.message.from.address));
        const dmarcPass = info.message.auth?.dmarc === "pass";
        if (!sameOrg && !dmarcPass && !a.confirmed) {
          return { ok: true, how: "confirm", to: to.address };
        }
        const rl = await ctx.runMutation(internal.users.consumeRateLimit, {
          key: `unsub:${who.userId}`,
          limit: 30,
          windowMs: 24 * 60 * 60_000,
        });
        if (!rl.ok) return { ok: false, error: "Too many unsubscribe emails today. Try again tomorrow." };
        await sendFrom(
          ctx,
          who.userId,
          { from: info.from.address, to: [to.address], subject: "unsubscribe", text: "unsubscribe", html: "<p>unsubscribe</p>" },
          `echomail-unsub-${a.messageId}`,
        );
        await ctx.runMutation(internal.fileData.markUnsubscribed, { messageId: a.messageId });
        return { ok: true, how: "email", to: to.address };
      }
      if (u.http) return { ok: true, how: "open", url: u.http };
      return { ok: false, error: "Add an address you can send from to unsubscribe by email." };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? explainResendError(e) : "Unsubscribe failed." };
    }
  },
});

/** Accept / Tentative / Decline: a METHOD:REPLY to the organizer. */
export const respondInvite = action({
  args: {
    sessionToken: v.string(),
    messageId: v.id("messages"),
    answer: v.union(v.literal("ACCEPTED"), v.literal("TENTATIVE"), v.literal("DECLINED")),
    confirmed: v.optional(v.boolean()),
  },
  handler: async (ctx, a): Promise<{ ok: true; organizer: string; summary: string } | { ok: false; needsConfirm: true; organizer: string; error: string } | Fail> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    const info = await ctx.runQuery(internal.fileData.messageForAction, { messageId: a.messageId, userId: who.userId });
    const inv = info?.message.invite;
    if (!info || !inv) return { ok: false, error: "This message has no invitation." };
    if (!info.from) return { ok: false, error: "Add an address you can send from first." };
    const orgRaw = inv.organizer ?? info.message.from.address;
    const orgParsed = !/[,;\s]/.test(orgRaw) ? parseAddress(orgRaw) : null;
    if (!orgParsed) return { ok: false, error: "This invitation's organizer address looks wrong." };
    const organizer = orgParsed.address;
    if (orgDomain(domainOf(organizer)) !== orgDomain(domainOf(info.message.from.address)) && !a.confirmed) {
      return { ok: false, needsConfirm: true, organizer, error: `Your answer goes to ${organizer}` };
    }
    const ics = buildReply({ invite: { ...inv, organizer }, attendee: info.message.recipientAddress ?? info.from.address, name: info.from.displayName ?? undefined, partstat: a.answer as Partstat });
    const word = { ACCEPTED: "Accepted", TENTATIVE: "Tentative", DECLINED: "Declined" }[a.answer];
    const safeSummary = inv.summary.replace(/[\r\n]+/g, " ").slice(0, 200);
    try {
      await sendFrom(
        ctx,
        who.userId,
        {
          from: formatAddress({ name: info.from.displayName ?? undefined, address: info.from.address }),
          to: [organizer],
          subject: `${word}: ${safeSummary}`,
          text: `${word}: ${safeSummary}\n`,
          html: `<p>${word}: ${safeSummary.replace(/</g, "&lt;")}</p>`,
          attachments: [{ filename: "invite.ics", content: Buffer.from(ics).toString("base64"), content_type: "text/calendar; method=REPLY; charset=utf-8" }],
          headers: { "In-Reply-To": info.message.messageId, References: info.message.messageId },
        },
        `echomail-rsvp-${a.messageId}-${a.answer}`,
      );
      await ctx.runMutation(internal.fileData.setInviteResponse, { messageId: a.messageId, response: a.answer });
      return { ok: true, organizer, summary: safeSummary };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});
