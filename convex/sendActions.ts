"use node";
// Sending: one Resend call per message. EchoMail writes its own Message-ID so replies thread everywhere.
import { randomUUID } from "node:crypto";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { caller } from "./lib/actionUser";
import { formatAddress, parseAddressList, textToHtml } from "./lib/mail";
import { explainResendError, sendEmail, type OutgoingAttachment } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { base64FromBytes, getBlobBytes } from "./lib/storage";

type Fail = { ok: false; error: string };
const MAX_RECIPIENTS = 50;

export const send = action({
  args: { sessionToken: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, a): Promise<{ ok: true; threadId: Id<"threads"> } | Fail> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    const s = await ctx.runQuery(internal.drafts.forSend, { userId: who.userId, draftId: a.draftId });
    if (!s) return { ok: false, error: "That draft is gone." };
    const { draft } = s;

    if (!s.from) return { ok: false, error: "Pick an address to send from." };
    if (!s.domainCanSend) return { ok: false, error: `${s.domainName ?? "That domain"} can't send yet. Finish its DNS records under Domains.` };
    const to = parseAddressList(draft.to);
    const cc = parseAddressList(draft.cc);
    const bcc = parseAddressList(draft.bcc);
    const bad = [draft.to, draft.cc, draft.bcc].join(",").split(/[,;]/).map((x) => x.trim()).filter((x) => x && !parseAddressList(x).length);
    if (bad.length) return { ok: false, error: `“${bad[0]}” isn't an email address.` };
    if (!to.length && !cc.length && !bcc.length) return { ok: false, error: "Add at least one recipient." };
    if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) return { ok: false, error: `Send to at most ${MAX_RECIPIENTS} people at once.` };

    if (!(await ctx.runMutation(internal.drafts.setSending, { draftId: draft._id, sending: true }))) return { ok: false, error: "This message is already sending." };

    try {
      const from = { name: s.from.displayName ?? undefined, address: s.from.address };
      const messageId = `<${randomUUID()}@${s.from.address.split("@")[1]}>`;
      const references = s.original ? [...s.original.references, s.original.messageId].slice(-30) : [];
      const headers: Record<string, string> = { "Message-ID": messageId };
      if (s.original) {
        headers["In-Reply-To"] = s.original.messageId;
        headers["References"] = references.join(" ");
      }
      const attachments: OutgoingAttachment[] = [];
      for (const at of s.attachments) {
        if (!at.blob) continue;
        attachments.push({ filename: at.filename, content: base64FromBytes(await getBlobBytes(ctx, at.blob)), content_type: at.contentType });
      }
      const text = draft.body.replace(/\s+$/, "") + "\n";
      const html = textToHtml(text);
      const subject = draft.subject.trim() || "(no subject)";
      const sent = await withResend(ctx, who.connectionId, (b) =>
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
        userId: who.userId,
        draftId: draft._id,
        addressId: s.from.id,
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
      });
      return { ok: true, threadId };
    } catch (e) {
      const error = explainResendError(e);
      await ctx.runMutation(internal.drafts.setSending, { draftId: draft._id, sending: false, error });
      return { ok: false, error };
    }
  },
});
