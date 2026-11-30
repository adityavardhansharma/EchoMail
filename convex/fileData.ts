import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

export const ownedAttachments = internalQuery({
  args: { userId: v.id("users"), ids: v.array(v.id("attachments")) },
  handler: async (ctx, { userId, ids }) => {
    const out = [];
    for (const id of ids) {
      const a = await ctx.db.get(id);
      if (a && a.userId === userId && a.status === "stored") out.push({ id: a._id, filename: a.filename, blob: a.blob ?? null });
    }
    return out;
  },
});

export const bodyBlob = internalQuery({
  args: { userId: v.id("users"), messageId: v.id("messages") },
  handler: async (ctx, { userId, messageId }) => {
    const m = await ctx.db.get(messageId);
    return m && m.userId === userId ? (m.bodyBlob ?? null) : null;
  },
});
