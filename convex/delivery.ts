// Delivery reports for mail you sent: delivered, bounced (with a reason you can act on) or marked as spam.
// Opens and clicks are deliberately not recorded for one-to-one mail.
import { v } from "convex/values";
import { internalMutation, mutation } from "./functions";
import type { Id } from "./_generated/dataModel";
import { bodyOf } from "./lib/messages";
import { fail, requireUser } from "./lib/auth";
import { bounceReason, nextStatus, type DeliveryStatus } from "./lib/delivery";
import { formatAddress } from "./lib/mail";
import { setThreadFields } from "./mail";

const STATUS: Record<string, DeliveryStatus> = { "email.delivered": "delivered", "email.bounced": "bounced", "email.complained": "complained" };

/** Webhook: applies one Resend event to the sent message it belongs to. Returns false for mail that isn't ours to track. */
export const apply = internalMutation({
  args: {
    resendId: v.string(),
    type: v.string(),
    at: v.number(),
    bounce: v.optional(v.object({ type: v.optional(v.string()), subType: v.optional(v.string()), message: v.optional(v.string()) })),
  },
  handler: async (ctx, a) => {
    const incoming = STATUS[a.type];
    if (!incoming) return false;
    const m = await ctx.db.query("messages").withIndex("by_resend", (i) => i.eq("resendId", a.resendId)).first();
    if (!m || m.direction !== "out") return false;
    const status = nextStatus(m.delivery?.status, incoming);
    if (!status) return true;
    const why = status === "bounced" ? bounceReason(a.bounce) : null;
    await ctx.db.patch(m._id, {
      delivery: {
        status,
        at: a.at,
        ...(why ? { reason: why.reason } : status === "complained" ? { reason: "The recipient marked it as spam. Resend won't send to them again." } : {}),
        ...(a.bounce?.message ? { detail: a.bounce.message.slice(0, 500) } : {}),
      },
    });
    if (status === "bounced") {
      // A bounce needs you: bring the thread back to the inbox, flagged, even if you'd marked it done.
      const t = await ctx.db.get(m.threadId);
      if (t) {
        if (t.folder === "archive" || t.folder === "snoozed" || t.folder === "aside") {
          await setThreadFields(ctx, t, { folder: "inbox", unread: true, bounced: true });
        } else {
          await setThreadFields(ctx, t, { unread: true, bounced: true });
        }
      }
    }
    return true;
  },
});

/** A new draft with the bounced message's recipients, subject and text, in the same thread, to fix and send again. */
export const retry = mutation({
  args: { sessionToken: v.string(), messageId: v.id("messages") },
  handler: async (ctx, a): Promise<Id<"drafts">> => {
    const userId = await requireUser(ctx, a.sessionToken);
    const m = await ctx.db.get(a.messageId);
    if (!m || m.userId !== userId || m.direction !== "out") fail("That message is gone.");
    const from = await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", m!.from.address)).first();
    return ctx.db.insert("drafts", {
      userId,
      mode: "new",
      threadId: m!.threadId,
      fromAddressId: from && from.userId === userId ? from._id : undefined,
      to: m!.to.map(formatAddress).join(", "),
      cc: m!.cc.map(formatAddress).join(", "),
      bcc: "",
      subject: m!.subject,
      body: (await bodyOf(ctx, m!)).text ?? "",
      updatedAt: Date.now(),
    });
  },
});
