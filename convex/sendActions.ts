"use node";
// Sending: one Resend call per message. EchoMail writes its own Message-ID so replies thread everywhere.
// Drafts are queued by drafts.queueSend (undo window or a chosen time) and delivered here by the scheduler.
import { randomUUID } from "node:crypto";
import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { caller } from "./lib/actionUser";
import { formatAddress, parseAddressList, recipientsProblem, textToHtml } from "./lib/mail";
import { explainResendError, sendEmail, type OutgoingAttachment } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { base64FromBytes, getBlobBytes } from "./lib/storage";

type Fail = { ok: false; error: string };
type Result = { ok: true; threadId: Id<"threads"> } | Fail;

async function deliverDraft(ctx: ActionCtx, userId: Id<"users">, connectionId: Id<"resendConnections">, draftId: Id<"drafts">, queued: boolean): Promise<Result> {
  const s = await ctx.runQuery(internal.drafts.forSend, { userId, draftId });
  if (!s) return { ok: false, error: "That draft is gone." };
  const { draft } = s;
  const stop = async (error: string): Promise<Fail> => {
    if (queued) await ctx.runMutation(internal.drafts.setSending, { draftId, sending: false, error, clearSchedule: true });
    return { ok: false, error };
  };
  if (!s.from) return stop("Pick an address to send from.");
  if (!s.domainCanSend) return stop(`${s.domainName ?? "That domain"} can't send yet. Finish its DNS records under Domains.`);
  const problem = recipientsProblem(draft.to, draft.cc, draft.bcc);
  if (problem) return stop(problem);
  const to = parseAddressList(draft.to);
  const cc = parseAddressList(draft.cc);
  const bcc = parseAddressList(draft.bcc);

  // A shared inbox sends through its owner's Resend connection.
  let conn = connectionId;
  if (s.ownerId !== userId) {
    const owner = await ctx.runQuery(internal.users.connectionByUser, { userId: s.ownerId });
    if (!owner || owner.status !== "ok") return stop("The owner of this shared inbox needs to reconnect Resend first.");
    conn = owner._id;
  }
  if (!(await ctx.runMutation(internal.drafts.setSending, { draftId, sending: true }))) return { ok: false, error: "This message is already sending." };
  try {
    const from = { name: s.from.displayName ?? undefined, address: s.from.address };
    const messageId = `<${randomUUID()}@${s.from.address.split("@")[1]}>`;
    const references = s.original ? [...s.original.references, s.original.messageId].slice(-30) : [];
    const headers: Record<string, string> = { "Message-ID": messageId };
    if (s.original) {
      headers["In-Reply-To"] = s.original.messageId;
      headers["References"] = references.join(" ");
    }
    const stored = s.attachments.filter((at): at is typeof at & { blob: NonNullable<typeof at.blob> } => !!at.blob);
    const loaded = await Promise.all(stored.map(async (at) => ({ at, bytes: await getBlobBytes(ctx, at.blob) })));
    const attachments: OutgoingAttachment[] = [];
    let totalBytes = 0;
    for (const { at, bytes } of loaded) {
      totalBytes += bytes.length;
      if (totalBytes > 30 * 1024 * 1024) throw new Error("Attachments can add up to 30 MB per email.");
      attachments.push({ filename: at.filename, content: base64FromBytes(bytes), content_type: at.contentType });
    }
    const text = draft.body.replace(/\s+$/, "") + "\n";
    const html = textToHtml(text);
    const subject = draft.subject.trim() || "(no subject)";
    const sent = await withResend(ctx, conn, (b) =>
      sendEmail(
        b,
        {
          from: formatAddress(from),
          to: to.map(formatAddress),
          ...(cc.length ? { cc: cc.map(formatAddress) } : {}),
          ...(bcc.length ? { bcc: bcc.map(formatAddress) } : {}),
          subject,
          text,
          html,
          headers,
          ...(attachments.length ? { attachments } : {}),
        },
        `echomail-${draft._id}-${draft.updatedAt}`,
      ),
    );
    const threadId = await ctx.runMutation(internal.drafts.insertSent, {
      userId: s.ownerId,
      ...(s.ownerId !== userId ? { sentBy: userId } : {}),
      draftId: draft._id,
      ...(s.from.addressId ? { addressId: s.from.addressId } : {}),
      ...(s.from.aliasId ? { aliasId: s.from.aliasId } : {}),
      resendId: sent.id,
      messageId,
      inReplyTo: s.original?.messageId,
      references,
      from,
      to,
      cc,
      bcc,
      subject,
      text,
      html,
      followUpDays: draft.followUpDays,
    });
    return { ok: true, threadId };
  } catch (e) {
    const error = explainResendError(e);
    await ctx.runMutation(internal.drafts.setSending, { draftId, sending: false, error, clearSchedule: true });
    return { ok: false, error };
  }
}

/** Sends now, skipping the undo window (used by tests and the "Send now" button on a scheduled draft). */
export const send = action({
  args: { sessionToken: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, a): Promise<Result> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    await ctx.runMutation(internal.drafts.clearScheduleInternal, { userId: who.userId, draftId: a.draftId });
    return deliverDraft(ctx, who.userId, who.connectionId, a.draftId, false);
  },
});

/** Runs when the undo window closes or the scheduled time arrives. */
export const deliver = internalAction({
  args: { draftId: v.id("drafts") },
  handler: async (ctx, { draftId }): Promise<Result> => {
    const owner = await ctx.runQuery(internal.drafts.ownerOf, { draftId });
    if (!owner) return { ok: false, error: "That draft is gone." };
    const conn = await ctx.runQuery(internal.users.connectionByUser, { userId: owner });
    if (!conn) return { ok: false, error: "No Resend connection." };
    return deliverDraft(ctx, owner, conn._id, draftId, true);
  },
});
