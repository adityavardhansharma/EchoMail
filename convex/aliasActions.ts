"use node";
// Confirming an outside mailbox before any alias may forward to it.
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { randomToken, sha256Hex } from "./lib/crypto";
import { sendEmail } from "./lib/resend";
import { withResend } from "./lib/resendAuth";

export const sendVerification = internalAction({
  args: { destinationId: v.id("forwardDestinations") },
  handler: async (ctx, { destinationId }) => {
    const d = await ctx.runQuery(internal.aliases.destinationForAction, { id: destinationId });
    if (!d || d.verified) return "nothing to do";
    if (!d.from) return "no sending domain";
    const conn = await ctx.runQuery(internal.users.connectionByUser, { userId: d.userId });
    if (!conn) return "no connection";
    const token = randomToken();
    await ctx.runMutation(internal.aliases.setDestinationToken, { id: destinationId, tokenHash: await sha256Hex(token) });
    const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "");
    const link = `${site}/destinations/verify?token=${encodeURIComponent(token)}`;
    const text = `Someone asked EchoMail to forward alias mail to ${d.email}.\n\nIf that was you, confirm here:\n${link}\n\nIf not, ignore this email. Nothing will be forwarded.\n`;
    await withResend(ctx, conn._id, (b) =>
      sendEmail(
        b,
        {
          from: `EchoMail <${d.from}>`,
          to: [d.email],
          subject: "Confirm forwarding to this mailbox",
          text,
          html: `<div style="font:14px/1.5 system-ui,sans-serif"><p>Someone asked EchoMail to forward alias mail to <b>${d.email}</b>.</p><p><a href="${link}">Confirm this mailbox</a></p><p style="color:#666">If that wasn't you, ignore this email. Nothing will be forwarded.</p></div>`,
          headers: {},
        },
        `echomail-verify-${destinationId}-${Date.now()}`,
      ),
    );
    return "sent";
  },
});
