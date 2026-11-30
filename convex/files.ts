"use node";
// Private files: every link is checked for ownership and expires after ~5 minutes.
import { v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getBlobBytes, signedUrl, uploadTarget as target, type UploadTarget } from "./lib/storage";

type Fail = { ok: false; error: string };

async function userOf(ctx: ActionCtx, token: string) {
  return ctx.runQuery(internal.sessions.resolve, { sessionToken: token });
}

async function signedUrlsHandler(
  ctx: ActionCtx,
  a: { sessionToken: string; attachmentIds: Id<"attachments">[]; download?: boolean },
): Promise<{ ok: true; urls: Record<string, string>; expiresAt: number } | Fail> {
  const userId = await userOf(ctx, a.sessionToken);
  if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
  if (a.attachmentIds.length > 100) return { ok: false, error: "Too many files at once." };
  const atts = await ctx.runQuery(internal.fileData.ownedAttachments, { userId, ids: a.attachmentIds });
  const urls: Record<string, string> = {};
  for (const at of atts) if (at.blob) urls[at.id] = await signedUrl(ctx, at.blob, { filename: at.filename, download: a.download });
  return { ok: true, urls, expiresAt: Date.now() + 270_000 };
}

export const signedUrls = action({
  args: { sessionToken: v.string(), attachmentIds: v.array(v.id("attachments")), download: v.optional(v.boolean()) },
  handler: signedUrlsHandler,
});

export const uploadTarget = action({
  args: { sessionToken: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; target: UploadTarget } | Fail> => {
    const userId = await userOf(ctx, a.sessionToken);
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    return { ok: true, target: await target(ctx, userId) };
  },
});

/** HTML bodies too large to keep in the database. */
export const loadBody = action({
  args: { sessionToken: v.string(), messageId: v.id("messages") },
  handler: async (ctx, a): Promise<{ ok: true; html: string } | Fail> => {
    const userId = await userOf(ctx, a.sessionToken);
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    const blob = await ctx.runQuery(internal.fileData.bodyBlob, { userId, messageId: a.messageId });
    if (!blob) return { ok: false, error: "This message has no stored body." };
    return { ok: true, html: new TextDecoder().decode(await getBlobBytes(ctx, blob)) };
  },
});
