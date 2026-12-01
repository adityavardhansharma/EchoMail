"use node";
import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { signedUrl } from "./lib/storage";

const FOLDER_KEYWORD: Record<string, string> = { inbox: "Inbox", later: "Inbox", aside: "Inbox", snoozed: "Inbox", screener: "Inbox", spam: "Spam", trash: "Trash", archive: "Archived" };

export type ExportItem = {
  from: { name?: string; address: string };
  to: { name?: string; address: string }[];
  cc: { name?: string; address: string }[];
  bcc: { name?: string; address: string }[];
  replyTo: { name?: string; address: string }[];
  subject: string;
  date: number;
  messageId: string;
  inReplyTo?: string;
  references: string[];
  text: string;
  html: string | null;
  htmlUrl: string | null;
  attachments: { filename: string; contentType: string; contentId?: string; inline: boolean; url: string }[];
  /** X-Keywords: folder, read state and labels, so EchoMail (and most clients) can restore them. */
  keywords: string[];
};

/** One page of the full export. Links in it expire after ~5 minutes, so the app downloads them right away. */
export const page = action({
  args: { sessionToken: v.string(), cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ ok: true; items: ExportItem[]; cursor: string; done: boolean } | { ok: false; error: string }> => {
    const userId = await ctx.runQuery(internal.sessions.resolve, { sessionToken: a.sessionToken });
    if (!userId) return { ok: false, error: "You're signed out. Sign in again." };
    const res = await ctx.runQuery(internal.exportData.page, { userId, paginationOpts: { numItems: Math.max(1, Math.min(100, a.size ?? 15)), cursor: a.cursor } });
    const items: ExportItem[] = [];
    for (const { message: m, labels, folder, attachments } of res.items) {
      const keywords = [FOLDER_KEYWORD[folder] ?? "Archived", m.unread ? "Unread" : "Opened", ...(m.starred ? ["Starred"] : []), ...(m.direction === "out" ? ["Sent"] : []), ...labels];
      items.push({
        from: m.from,
        to: m.to,
        cc: m.cc,
        bcc: m.bcc,
        replyTo: m.replyTo,
        subject: m.subject,
        date: m.date,
        messageId: m.messageId,
        inReplyTo: m.inReplyTo,
        references: m.references,
        text: m.text ?? m.snippet,
        html: m.html ?? null,
        htmlUrl: m.bodyBlob ? await signedUrl(ctx, m.bodyBlob) : null,
        attachments: await Promise.all(attachments.map(async (x) => ({ filename: x.filename, contentType: x.contentType, contentId: x.contentId, inline: x.inline, url: await signedUrl(ctx, x.blob, { filename: x.filename, download: true }) }))),
        keywords,
      });
    }
    return { ok: true, items, cursor: res.continueCursor, done: res.isDone };
  },
});
