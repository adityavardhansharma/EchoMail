// Files: every attachment you've received or sent, in one place, without opening the email first.
// Signature logos and spacer images are left out; the same file sent twice shows once; older versions are marked.
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { maybeUser } from "./lib/auth";
import { collapse, fileKind, isClutter, type FileRow } from "./lib/fileLibrary";

const SCAN = 3000;

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const atts = await ctx.db.query("attachments").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(SCAN);
    const msgCache = new Map<string, Doc<"messages"> | null>();
    const rows: Omit<FileRow, "copies" | "versions" | "superseded">[] = [];
    let clutter = 0;
    for (const x of atts) {
      if (!x.messageId || x.inline || x.status !== "stored") continue;
      if (isClutter(x.filename, x.contentType, x.size)) {
        clutter++;
        continue;
      }
      if (!msgCache.has(x.messageId)) msgCache.set(x.messageId, await ctx.db.get(x.messageId));
      const m = msgCache.get(x.messageId);
      if (!m || m.userId !== userId || m.folder === "spam" || m.folder === "trash") continue;
      rows.push({
        id: x._id,
        filename: x.filename,
        contentType: x.contentType,
        size: x.size,
        kind: fileKind(x.filename, x.contentType),
        date: m.date,
        threadId: m.threadId,
        messageId: m._id,
        subject: m.subject || "(no subject)",
        from: m.from,
        direction: m.direction,
      });
    }
    const files = collapse(rows).slice(0, 800);
    const counts: Record<string, number> = { all: files.length };
    for (const f of files) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
    return { files, counts, clutter, capped: atts.length >= SCAN };
  },
});
