"use node";
// email.received → a stored, threaded message. Runs in the background after the webhook returns 200.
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
  type Addr,
} from "./lib/mail";
import { getReceivedEmail, listReceivedAttachments, listReceivedEmails, ResendError, type ReceivedEmail } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { parseInvite } from "./lib/ics";
import { parseListId, parseUnsubscribe, spamScore } from "./lib/inboundSignals";
import { bytesFromBase64, putBlob, type BlobRef } from "./lib/storage";

/** HTML bodies above this go to blob storage (Convex documents max out at 1 MB). */
export const INLINE_HTML_MAX = 500_000;
const INLINE_TEXT_MAX = 200_000;
const ATTACHMENT_MAX = 50 * 1024 * 1024;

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

async function ingestOne(ctx: ActionCtx, connectionId: Id<"resendConnections">, emailId: string): Promise<string> {
  const conn = await ctx.runQuery(internal.users.connectionById, { id: connectionId });
  if (!conn) return "no-connection";
  const userId = conn.userId;
  const prior = await ctx.runQuery(internal.mail.seen, { resendId: emailId });
  if (prior === "stored" || prior === "dropped") return prior;

  const email = await withResend(ctx, connectionId, (b) => getReceivedEmail(b, emailId));
  const n = normalizeReceived(email);

  // Only mail for one of the user's addresses becomes a message; the rest is dropped (catch-all arrives in Phase 3).
  const candidates = [...n.receivedFor, ...n.to.map((a) => a.address), ...n.cc.map((a) => a.address), ...(email.to ?? []).map((x) => x.toLowerCase())];
  const inbox = await ctx.runQuery(internal.mail.recipientInbox, { userId, candidates });
  if (!inbox) {
    await ctx.runMutation(internal.mail.markSeen, { resendId: emailId, userId, outcome: "dropped" });
    return "dropped";
  }

  // Attachments: copy to our storage now; Resend's download links expire.
  const attachments: AttachmentRow[] = [];
  let invite: ReturnType<typeof parseInvite> = null;
  if ((email.attachments ?? []).length) {
    const metas = await withResend(ctx, connectionId, (b) => listReceivedAttachments(b, emailId));
    for (const m of metas) {
      const row: AttachmentRow = {
        filename: (m.filename || "attachment").slice(0, 255),
        contentType: m.content_type || "application/octet-stream",
        size: m.size ?? 0,
        contentId: m.content_id ? m.content_id.replace(/^<|>$/g, "") : undefined,
        inline: m.content_disposition === "inline" && !!m.content_id,
        status: "failed",
      };
      try {
        if (!m.download_url) throw new Error("No download link.");
        const bytes = await download(m.download_url);
        if (!invite && (/text\/calendar/i.test(row.contentType) || /\.ics$/i.test(row.filename)) && bytes.length < 512_000) {
          invite = parseInvite(new TextDecoder().decode(bytes));
        }
        row.blob = await putBlob(ctx, userId, bytes, row.contentType);
        row.size = bytes.length;
        row.status = "stored";
      } catch {
        /* kept as failed: the message still arrives, the file shows as unavailable */
      }
      attachments.push(row);
    }
  }

  // Inline data: images move to storage and the HTML points at cid: references instead.
  let html = email.html ?? undefined;
  if (html) {
    const extracted = extractDataUris(html);
    html = extracted.html;
    for (const img of extracted.images) {
      const bytes = bytesFromBase64(img.base64);
      attachments.push({
        filename: `${img.cid}.${img.contentType.split("/")[1]?.replace(/[^a-z0-9]/g, "") || "img"}`,
        contentType: img.contentType,
        size: bytes.length,
        contentId: img.cid,
        inline: true,
        blob: await putBlob(ctx, userId, bytes, img.contentType),
        status: "stored",
      });
    }
  }
  const text = (email.text ?? (html ? htmlToText(html) : "")).slice(0, INLINE_TEXT_MAX);
  let bodyBlob: BlobRef | undefined;
  if (html && html.length > INLINE_HTML_MAX) {
    bodyBlob = await putBlob(ctx, userId, new TextEncoder().encode(html), "text/html; charset=utf-8", "body");
    html = undefined;
  }

  const visibleNames = attachments.filter((a) => !a.inline).map((a) => a.filename);
  const auth = email.authentication ?? undefined;
  const unsubscribe = parseUnsubscribe(email.headers) ?? undefined;
  const listId = parseListId(email.headers);
  const spam = spamScore({ from: n.from, replyTo: n.replyTo, subject: n.subject, text, auth });
  const result = await ctx.runMutation(internal.mail.insertInbound, {
    userId,
    addressId: inbox.addressId,
    recipientAddress: inbox.address,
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
    unsubscribe,
    listId,
    invite: invite ?? undefined,
    spam: spam.score > 0 ? spam : undefined,
  });
  await ctx.runMutation(internal.mail.markSeen, { resendId: emailId, userId, outcome: "stored" });
  return result.stored ? "stored" : "duplicate";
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
        for (const r of recent) {
          if (await ctx.runQuery(internal.mail.seen, { resendId: r.id })) continue;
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
