"use node";
// email.received → a stored, threaded message. Runs in the background after the webhook returns 200.
import { isReactionPart, parseReaction } from "./lib/reactions";
import { extractHighlight, trustedForHighlights } from "./lib/highlights";
import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  buildSearchText,
  extractDataUris,
  guessKind,
  header,
  htmlToText,
  normalizeSubject,
  parseAddress,
  parseAddressList,
  parseMessageIds,
  snippetOf,
  formatAddress,
  textToHtml,
  type Addr,
  type MailKind as Kind,
} from "./lib/mail";
import { getReceivedEmail, listReceivedAttachments, listReceivedEmails, ResendError, sendEmail, type OutgoingAttachment, type OutgoingEmail, type ReceivedEmail } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { parseInvite } from "./lib/ics";
import { parseListId, parseUnsubscribe, spamScore, SPAM_THRESHOLD } from "./lib/inboundSignals";
import { reverseLocal } from "./lib/aliases";
import { randomToken, sha256Hex } from "./lib/crypto";
import { randomInt, randomUUID } from "node:crypto";
import { base64FromBytes, bytesFromBase64, putBlob, putHtmlBody, type BlobRef } from "./lib/storage";

/**
 * HTML bodies above this go to blob storage (gzipped in R2: 5-8x smaller, $0 egress, keeps Convex DB lean).
 * Tiny replies (<= 8 KB) stay inline so personal mail opens with zero extra round-trips.
 */
export const INLINE_HTML_MAX = 8_192;
const INLINE_TEXT_MAX = 200_000;
const ATTACHMENT_MAX = 50 * 1024 * 1024;
/** Resend's 40 MB per email is after base64; keep forwarded files under ~28 MB of raw bytes. */
const FORWARD_MAX = 28 * 1024 * 1024;

type AttachmentRow = {
  filename: string;
  contentType: string;
  size: number;
  contentId?: string;
  inline: boolean;
  blob?: BlobRef;
  status: "stored" | "failed";
};

function parseDate(s: string | undefined | null): number | null {
  if (!s) return null;
  // Resend's own timestamps look like "2026-11-30 10:00:00.123+00"; mail Date headers are RFC 2822.
  const resendStyle = /^\d{4}-\d\d-\d\d \d/.test(s);
  const t = Date.parse(resendStyle ? s.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00") : s);
  return Number.isFinite(t) ? t : null;
}

/** Received mail as Resend gives it → the fields we store. Pure, exported for tests. */
export function normalizeReceived(e: ReceivedEmail) {
  const h = e.headers ?? {};
  const from = parseAddress(header(h, "from") ?? "") ?? parseAddress(e.from) ?? { address: (e.from || "unknown@unknown").toLowerCase() };
  const to = parseAddressList(header(h, "to") ?? e.to ?? []);
  const cc = parseAddressList(header(h, "cc") ?? e.cc ?? []);
  const replyTo = parseAddressList(header(h, "reply-to") ?? e.reply_to ?? []);
  const subject = (e.subject ?? header(h, "subject") ?? "").trim();
  const messageId = parseMessageIds(e.message_id ?? header(h, "message-id"))[0] ?? `<${e.id}@resend.inbound>`;
  const inReplyTo = parseMessageIds(header(h, "in-reply-to"))[0];
  const references = parseMessageIds(header(h, "references"));
  const date = parseDate(header(h, "date")) ?? parseDate(e.created_at) ?? Date.now();
  return { from, to, cc, replyTo, subject, messageId, inReplyTo, references, date, receivedFor: (e.received_for ?? []).map((x) => x.toLowerCase()) };
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Attachment download failed (${res.status}).`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > ATTACHMENT_MAX) throw new Error("Attachment too large.");
  return new Uint8Array(await res.arrayBuffer());
}

type Downloaded = { row: AttachmentRow; bytes?: Uint8Array };

/** Sends with the user's Resend connection; used for alias forwards and reverse-alias replies. */
async function relay(ctx: ActionCtx, connectionId: Id<"resendConnections">, email: OutgoingEmail, key: string) {
  const domain = parseAddress(email.from)?.address.split("@")[1] ?? "echomail.invalid";
  return withResend(ctx, connectionId, (b) => sendEmail(b, { ...email, headers: { "Message-ID": `<${randomUUID()}@${domain}>`, ...(email.headers ?? {}) } }, key));
}

function outgoingFiles(files: Downloaded[]): { attachments: OutgoingAttachment[]; skipped: number } {
  const attachments: OutgoingAttachment[] = [];
  let total = 0;
  let skipped = 0;
  for (const f of files) {
    if (!f.bytes) continue;
    if (total + f.bytes.length > FORWARD_MAX) {
      skipped++;
      continue;
    }
    total += f.bytes.length;
    attachments.push({ filename: f.row.filename, content: base64FromBytes(f.bytes), content_type: f.row.contentType, ...(f.row.inline && f.row.contentId ? { content_id: f.row.contentId } : {}) });
  }
  return { attachments, skipped };
}

async function ingestOne(ctx: ActionCtx, connectionId: Id<"resendConnections">, emailId: string): Promise<string> {
  // Who it's for and whether we've had it, in one round trip.
  const { userId, prior } = await ctx.runQuery(internal.inbound.start, { connectionId, emailId });
  if (!userId) return "no-connection";
  if (prior) return prior;

  const email = await withResend(ctx, connectionId, (b) => getReceivedEmail(b, emailId));
  const n = normalizeReceived(email);

  // An inbox, an alias, a reverse alias, or catch-all on the domain. Route by envelope recipients first.
  const candidates = n.receivedFor.length ? n.receivedFor : [...n.to.map((a) => a.address), ...n.cc.map((a) => a.address)];
  const route = await ctx.runMutation(internal.aliases.route, { userId, candidates });
  const finish = async (outcome: string) => {
    await ctx.runMutation(internal.mail.markSeen, { resendId: emailId, userId, outcome });
    return outcome;
  };
  if (!route) return finish("dropped");
  if (route.type === "blocked") {
    await ctx.runMutation(internal.aliases.recordCount, { aliasId: route.aliasId, field: "blocked" });
    return finish("blocked");
  }

  // Files: download now (Resend's links expire), keep in storage only when the mail is stored.
  const files: Downloaded[] = [];
  let invite: ReturnType<typeof parseInvite> = null;
  let reaction: string | null = null;
  if ((email.attachments ?? []).length) {
    const metas = await withResend(ctx, connectionId, (b) => listReceivedAttachments(b, emailId));
    const downloaded = await Promise.all(
      metas.map(async (m) => {
        const row: AttachmentRow = {
          filename: (m.filename || "attachment").slice(0, 255),
          contentType: m.content_type || "application/octet-stream",
          size: m.size ?? 0,
          contentId: m.content_id ? m.content_id.replace(/^<|>$/g, "") : undefined,
          inline: m.content_disposition === "inline" && !!m.content_id,
          status: "failed",
        };
        const f: Downloaded = { row };
        try {
          if (!m.download_url) throw new Error("No download link.");
          f.bytes = await download(m.download_url);
          row.size = f.bytes.length;
        } catch {
          /* kept as failed: the message still arrives, the file shows as unavailable */
        }
        return { f, disposition: m.content_disposition ?? undefined };
      }),
    );
    for (const { f, disposition } of downloaded) {
      if (f.bytes && !reaction && isReactionPart(f.row.contentType, disposition) && f.bytes.length < 4096) {
        reaction = parseReaction(new TextDecoder().decode(f.bytes));
        if (reaction) continue; // the reaction part isn't a file
      }
      if (f.bytes && !invite && (/text\/calendar/i.test(f.row.contentType) || /\.ics$/i.test(f.row.filename)) && f.bytes.length < 512_000) {
        invite = parseInvite(new TextDecoder().decode(f.bytes));
      }
      files.push(f);
    }
  }

  // Highlights: schema.org data in the raw HTML, only from authenticated senders.
  const highlight = email.html && trustedForHighlights(email.authentication ?? undefined) ? extractHighlight(email.html) : null;

  // Inline data: images become cid: attachments.
  let html = email.html ?? undefined;
  if (html) {
    const extracted = extractDataUris(html);
    html = extracted.html;
    for (const img of extracted.images) {
      const bytes = bytesFromBase64(img.base64);
      files.push({
        row: { filename: `${img.cid}.${img.contentType.split("/")[1]?.replace(/[^a-z0-9]/g, "") || "img"}`, contentType: img.contentType, size: bytes.length, contentId: img.cid, inline: true, status: "failed" },
        bytes,
      });
    }
  }
  const text = (email.text ?? (html ? htmlToText(html) : "")).slice(0, INLINE_TEXT_MAX);
  const auth = email.authentication ?? undefined;
  const spam = spamScore({ from: n.from, replyTo: n.replyTo, subject: n.subject, text, auth });

  // A verified outside mailbox replied to a reverse alias: send it on from the alias. Their address never shows.
  if (route.type === "reverse") {
    const a = email.authentication ?? {};
    const authed = a.dmarc === "pass" || (a.dkim === "pass" && a.spf === "pass");
    if (!route.destinations.includes(n.from.address) || !authed) {
      await ctx.runMutation(internal.aliases.recordCount, { aliasId: route.aliasId, field: "blocked" });
      return finish("blocked");
    }
    const rl = await ctx.runMutation(internal.users.consumeRateLimit, {
      key: `reverse:${route.aliasId}`,
      limit: 200,
      windowMs: 24 * 60 * 60_000,
    });
    if (!rl.ok) {
      await ctx.runMutation(internal.aliases.recordCount, { aliasId: route.aliasId, field: "blocked" });
      return finish("blocked");
    }
    const scrub = (s: string) => route.destinations.reduce((acc, d) => acc.split(d).join(route.aliasAddress), s);
    const { attachments } = outgoingFiles(files);
    await relay(
      ctx,
      connectionId,
      {
        from: route.aliasAddress,
        to: [formatAddress({ name: route.contactName ?? undefined, address: route.contact })],
        subject: n.subject || "(no subject)",
        text: scrub(email.text ?? htmlToText(html ?? "")),
        html: scrub(html ?? textToHtml(email.text ?? "")),
        headers: route.lastMessageId ? { "In-Reply-To": route.lastMessageId, References: route.lastMessageId } : {},
        ...(attachments.length ? { attachments } : {}),
      },
      `echomail-rv-${emailId}`,
    );
    await ctx.runMutation(internal.aliases.recordCount, { aliasId: route.aliasId, field: "replied" });
    return finish("relayed");
  }

  // Forward alias mail to verified outside mailboxes, from a reverse alias on the user's own domain (DKIM-signed, never spoofed).
  let forwarded = 0;
  if (route.type === "alias" && route.forwardTo.length && spam.score < SPAM_THRESHOLD) {
    const candidates = Array.from({ length: 5 }, () => reverseLocal(() => randomInt(0, 2 ** 31) / 2 ** 31));
    const disableToken = randomToken();
    const { address: reverse } = await ctx.runMutation(internal.aliases.reverseFor, {
      aliasId: route.aliasId,
      contact: n.from.address,
      contactName: n.from.name,
      messageId: n.messageId,
      candidates,
      disableTokenHash: await sha256Hex(disableToken),
    });
    const { attachments, skipped } = outgoingFiles(files);
    const note = skipped ? `\n\n[EchoMail: ${skipped} attachment(s) were too large to forward.]` : "";
    const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "");
    const disableUrl = site ? `${site}/aliases/disable?token=${encodeURIComponent(disableToken)}` : "";
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const fwdText = `${text}${note}\n\n---\nForwarded via ${route.address}${disableUrl ? ` · Disable: ${disableUrl}` : ""}`;
    const fwdHtmlBase = html ?? textToHtml(text + note);
    const fwdHtml = `${fwdHtmlBase}<div style="margin-top:20px;padding-top:10px;border-top:1px solid #e5e5e5;font:12px/1.5 system-ui,sans-serif;color:#666">Forwarded via <span style="font-family:monospace">${esc(route.address)}</span>${disableUrl ? ` · <a href="${disableUrl}" style="color:#444">Disable this alias</a>` : ""}</div>`;
    for (const to of route.forwardTo) {
      try {
        await relay(
          ctx,
          connectionId,
          {
            from: formatAddress({ name: `${n.from.name ?? n.from.address} via ${route.address.split("@")[0]}`, address: reverse }),
            reply_to: [reverse],
            to: [to],
            subject: n.subject || "(no subject)",
            text: fwdText,
            html: fwdHtml,
            headers: { "X-EchoMail-Alias": route.address },
            ...(attachments.length ? { attachments } : {}),
          },
          `echomail-fwd-${emailId}-${to}`,
        );
        forwarded++;
      } catch {
        /* the alias still counts the delivery; a failed forward shows in the alias stats */
      }
    }
  }

  const addressId = route.type === "address" ? route.addressId : route.toAddressId;
  if (!addressId) {
    await ctx.runMutation(internal.aliases.recordInbound, { aliasId: (route as { aliasId: Id<"aliases"> }).aliasId, sender: n.from.address, forwarded });
    return finish("forwarded");
  }

  const uploadFiles = Promise.all(
    files.map(async (f) => {
      if (f.bytes) {
        f.row.blob = await putBlob(ctx, userId, f.bytes, f.row.contentType);
        f.row.status = "stored";
      }
      return f.row;
    }),
  );
  const uploadBody = html && html.length > INLINE_HTML_MAX ? putHtmlBody(ctx, userId, html) : Promise.resolve(undefined);
  const [attachments, bodyBlob] = await Promise.all([uploadFiles, uploadBody]);
  if (bodyBlob) html = undefined;
  const visibleNames = attachments.filter((a) => !a.inline).map((a) => a.filename);
  // Queued, not written here: the user's drain applies it with whatever else arrived alongside (convex/inbound.ts),
  // marks it seen, and records the alias stats in the same transaction.
  await ctx.runMutation(internal.inbound.enqueue, {
    forwarded,
    message: {
    userId,
    addressId,
    recipientAddress: route.address,
    ...(route.type === "alias" ? { aliasId: route.aliasId, ...(route.toKind ? { forceKind: route.toKind as Kind } : {}) } : {}),
    resendId: emailId,
    messageId: n.messageId,
    inReplyTo: n.inReplyTo,
    references: n.references.slice(-50),
    from: n.from,
    to: n.to.slice(0, 100),
    cc: n.cc.slice(0, 100),
    bcc: [],
    replyTo: n.replyTo.slice(0, 10),
    subject: n.subject.slice(0, 998),
    subjectKey: normalizeSubject(n.subject),
    date: n.date,
    snippet: snippetOf(text),
    text,
    html,
    bodyBlob,
    auth: auth ? { spf: auth.spf, dkim: auth.dkim, dmarc: auth.dmarc } : undefined,
    searchText: buildSearchText({ subject: n.subject, from: n.from, to: n.to, cc: n.cc, text, attachmentNames: visibleNames }),
    kind: invite ? "person" : guessKind({ from: n.from as Addr, subject: n.subject, headers: email.headers }),
    attachments,
    unsubscribe: parseUnsubscribe(email.headers) ?? undefined,
    listId: parseListId(email.headers),
    invite: invite ?? undefined,
    spam: spam.score > 0 ? spam : undefined,
    ...(reaction && n.inReplyTo ? { reactionEmoji: reaction } : {}),
    ...(highlight ? { highlight } : {}),
    },
  });
  return "queued";
}

export const received = internalAction({
  args: { connectionId: v.id("resendConnections"), emailId: v.string(), svixId: v.optional(v.string()), attempt: v.optional(v.number()) },
  handler: async (ctx, a) => {
    let outcome: string;
    try {
      outcome = await ingestOne(ctx, a.connectionId, a.emailId);
    } catch (e) {
      const attempt = a.attempt ?? 0;
      const retryable = !(e instanceof ResendError) || e.status === 429 || e.status >= 500;
      if (retryable && attempt < 5) {
        // 10s, 40s, 2.5m, 10m, 40m — reconciliation is the backstop after that.
        await ctx.scheduler.runAfter(10_000 * 4 ** attempt, internal.ingest.received, { ...a, attempt: attempt + 1 });
        outcome = `retry ${attempt + 1}`;
      } else outcome = `failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
    }
    if (a.svixId) await ctx.runMutation(internal.users.setWebhookOutcome, { svixId: a.svixId, outcome });
    return outcome;
  },
});

/** Cron: catches mail whose webhook never arrived. */
export const reconcile = internalAction({
  args: {},
  handler: async (ctx) => {
    const conns = await ctx.runQuery(internal.users.activeConnections, {});
    let scheduled = 0;
    for (const c of conns) {
      try {
        const recent = await withResend(ctx, c.id, (b) => listReceivedEmails(b, 50));
        if (!recent.length) continue;
        const already = new Set(await ctx.runQuery(internal.mail.seenBatch, { resendIds: recent.map((r) => r.id) }));
        for (const r of recent) {
          if (already.has(r.id)) continue;
          await ctx.scheduler.runAfter(scheduled * 250, internal.ingest.received, { connectionId: c.id, emailId: r.id });
          scheduled++;
        }
      } catch {
        /* connection needs reconnect or Resend is down; next run */
      }
    }
    return scheduled;
  },
});
