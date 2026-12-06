// Export: pages of messages with short-lived links to their files. The desktop app builds the
// .mbox or .eml files locally, so nothing large passes through Convex.
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { bodyOf } from "./lib/messages";

export const page = internalQuery({
  args: { userId: v.id("users"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { userId, paginationOpts }) => {
    const res = await ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", userId)).order("asc").paginate(paginationOpts);
    const items = [];
    for (const m of res.page) {
      const t = await ctx.db.get(m.threadId);
      const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
      const body = await bodyOf(ctx, m);
      items.push({
        message: { ...m, text: body.text ?? undefined, html: body.html ?? undefined },
        labels: t?.labels ?? [],
        folder: t?.folder ?? m.folder,
        attachments: atts.filter((a) => a.status === "stored" && a.blob).map((a) => ({ filename: a.filename, contentType: a.contentType, contentId: a.contentId, inline: a.inline, blob: a.blob! })),
      });
    }
    return { items, continueCursor: res.continueCursor, isDone: res.isDone };
  },
});
