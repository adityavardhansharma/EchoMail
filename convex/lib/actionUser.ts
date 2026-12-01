"use node";
// For actions: who is calling, and which Resend connection to use.
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";

export type Caller = { userId: Id<"users">; connectionId: Id<"resendConnections"> };

export async function caller(ctx: ActionCtx, sessionToken: string): Promise<Caller | { error: string }> {
  const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken });
  if (!userId) return { error: "You're signed out. Sign in again." };
  const conn = await ctx.runQuery(internal.users.connectionByUser, { userId });
  if (!conn) return { error: "Connect Resend first." };
  return { userId, connectionId: conn._id };
}
