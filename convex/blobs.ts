// Typed entry points for the native helper (helper/, Go), called over Convex's HTTP API. Runs in the default
// runtime (no "use node"), so there's no Node cold start on the path that opens a message.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalQuery } from "./_generated/server";
import { canRead } from "./fileData";
import { signedUrl } from "./lib/storage";
import { blobRef } from "./schema";

const item = v.object({ kind: v.union(v.literal("body"), v.literal("att")), id: v.string() });
const target = v.object({ id: v.string(), blob: blobRef, contentType: v.string(), size: v.number(), filename: v.optional(v.string()) });

export const targets = internalQuery({
  args: { userId: v.id("users"), items: v.array(item) },
  handler: async (ctx, { userId, items }) => {
    const found = await Promise.all(
      items.map(async (it) => {
        if (it.kind === "att") {
          const id = ctx.db.normalizeId("attachments", it.id);
          const a = id ? await ctx.db.get(id) : null;
          if (a && a.status === "stored" && a.blob && (await canRead(ctx, userId, a.userId, a.messageId)))
            return { id: it.id, blob: a.blob, contentType: a.contentType, size: a.size, filename: a.filename };
        } else {
          const id = ctx.db.normalizeId("messages", it.id);
          const m = id ? await ctx.db.get(id) : null;
          if (m && m.bodyBlob && (await canRead(ctx, userId, m.userId, m._id)))
            return { id: it.id, blob: m.bodyBlob, contentType: "text/html; charset=utf-8", size: 0 };
        }
        return null;
      }),
    );
    return found.filter((x): x is NonNullable<typeof x> => x !== null);
  },
  returns: v.array(target),
});

/** Short-lived signed links for bodies in storage and attachments, for the helper's permanent local cache. */
export const blobUrls = action({
  args: { sessionToken: v.string(), items: v.array(item) },
  returns: v.union(
    v.object({ ok: v.literal(true), urls: v.record(v.string(), v.object({ url: v.string(), contentType: v.string(), size: v.number() })) }),
    v.object({ ok: v.literal(false), error: v.string() }),
  ),
  handler: async (ctx, a): Promise<{ ok: true; urls: Record<string, { url: string; contentType: string; size: number }> } | { ok: false; error: string }> => {
    if (a.items.length > 100) return { ok: false, error: "Too many files at once." };
    const userId: Id<"users"> | null = await ctx.runQuery(internal.sessions.resolve, { sessionToken: a.sessionToken });
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    const found = await ctx.runQuery(internal.blobs.targets, { userId, items: a.items });
    const urls: Record<string, { url: string; contentType: string; size: number }> = {};
    await Promise.all(found.map(async (t) => (urls[t.id] = { url: await signedUrl(ctx, t.blob, { filename: t.filename }), contentType: t.contentType, size: t.size })));
    return { ok: true, urls };
  },
});
