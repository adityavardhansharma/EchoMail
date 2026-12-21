// Private files: every link is checked for ownership and expires after ~5 minutes (or coarse Edge bucket).
// Runs in Convex's default V8 runtime (no "use node" cold start).
import { v } from "convex/values";
import { action, query, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getBodyHtml, headR2Size, ownsUploadKey, signedUrl, uploadTarget as target, type UploadTarget } from "./lib/storage";
import { edgeConfig, signImagePass } from "./lib/edgeBlob";
import { maybeUser } from "./lib/auth";
import { blobRef } from "./schema";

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
  await Promise.all(
    atts.map(async (at) => {
      if (at.blob) urls[at.id] = await signedUrl(ctx, at.blob, { filename: at.filename, download: a.download });
    }),
  );
  return { ok: true, urls, expiresAt: Date.now() + 270_000 };
}

export const signedUrls = action({
  args: { sessionToken: v.string(), attachmentIds: v.array(v.id("attachments")), download: v.optional(v.boolean()) },
  handler: signedUrlsHandler,
});

const UPLOAD_MAX_BYTES = 60 * 1024 * 1024;
const ATTACH_LIMIT_BYTES = 30 * 1024 * 1024;

export const uploadTarget = action({
  args: { sessionToken: v.string(), size: v.optional(v.number()), contentType: v.optional(v.string()), preferEdge: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ ok: true; target: UploadTarget } | Fail> => {
    const userId = await userOf(ctx, a.sessionToken);
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    if (a.size !== undefined && (!Number.isInteger(a.size) || a.size <= 0 || a.size > UPLOAD_MAX_BYTES)) {
      return { ok: false, error: "That file size looks wrong." };
    }
    return {
      ok: true,
      target: await target(
        ctx,
        userId,
        a.size || a.preferEdge
          ? { size: a.size, contentType: a.contentType || "application/octet-stream", preferEdge: a.preferEdge, maxBytes: ATTACH_LIMIT_BYTES }
          : undefined,
      ),
    };
  },
});

/** Verifies the uploaded object's real size via R2 HEAD before attaching it to a draft. */
export const attachUpload = action({
  args: { sessionToken: v.string(), draftId: v.id("drafts"), blob: blobRef, filename: v.string(), size: v.number(), contentType: v.string() },
  handler: async (ctx, a): Promise<Id<"attachments">> => {
    const userId = await userOf(ctx, a.sessionToken);
    if (!userId) throw new Error("You're signed out. Sign in again.");
    let realSize = a.size;
    if (a.blob.kind === "r2") {
      if (!ownsUploadKey(userId, a.blob.key)) throw new Error("That upload isn't yours.");
      const head = await headR2Size(a.blob.key);
      if (head === null) throw new Error("Upload not found in storage.");
      if (head <= 0 || head > ATTACH_LIMIT_BYTES) throw new Error("That file size looks wrong.");
      realSize = head;
    }
    return ctx.runMutation(internal.drafts.attachInternal, {
      userId,
      draftId: a.draftId,
      blob: a.blob,
      filename: a.filename,
      size: realSize,
      contentType: a.contentType,
    });
  },
});

/**
 * Where the Cloudflare Worker is, so an app can connect to it before it has seen a message, and a pass for its image
 * proxy. Null parts mean "not set up here". EDGE_IMAGE_PROXY turns the proxy on once the Worker that has it is live.
 */
export const edgeAccess = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a): Promise<{ origin: string | null; imagePass: string | null } | null> => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const cfg = edgeConfig();
    return {
      origin: cfg?.url ?? null,
      imagePass: process.env.EDGE_IMAGE_PROXY === "1" ? await signImagePass(userId, Date.now(), cfg) : null,
    };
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
    return { ok: true, html: await getBodyHtml(ctx, blob) };
  },
});
