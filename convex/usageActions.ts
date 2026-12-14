"use node";
// Asks Resend for the quota with reads only. No longer shown in the apps (reads carry no quota headers); kept for
// the first 0.4.5 builds, which call it.
import { v } from "convex/values";
import { action } from "./_generated/server";
import { caller } from "./lib/actionUser";
import { explainResendError, readQuota } from "./lib/resend";
import { withResend } from "./lib/resendAuth";

/** `reported: false` means Resend answered without quota headers; usage then updates with the next send. */
export const refresh = action({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }): Promise<{ ok: true; reported: boolean } | { ok: false; error: string }> => {
    const who = await caller(ctx, sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    try {
      return { ok: true, reported: await withResend(ctx, who.connectionId, readQuota) };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});
