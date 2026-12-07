// Import from .mbox / .eml. The desktop app parses files locally and uploads files to storage itself;
// these mutations only store messages, dedupe by Message-ID and rebuild threads. No Resend calls, no quota.
import { v } from "convex/values";
import { query, type MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { insertMessage } from "./lib/messages";
import { addr, blobRef } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { ownsUploadKey, usingR2 } from "./lib/storage";
import { buildSearchText, domainOf, guessKind, htmlToText, normalizeSubject, participantsKey, snippetOf, type Addr } from "./lib/mail";
import { findThread, mergeParticipants } from "./mail";
import { touchContacts } from "./people";

export const importedMessage = v.object({
  messageId: v.optional(v.string()),
  inReplyTo: v.optional(v.string()),
  references: v.array(v.string()),
  from: v.optional(addr),
  to: v.array(addr),
  cc: v.array(addr),
  bcc: v.array(addr),
  replyTo: v.array(addr),
  subject: v.string(),
  date: v.number(),
  text: v.string(),
  html: v.optional(v.string()),
  bodyBlob: v.optional(blobRef),
  attachments: v.array(v.object({ filename: v.string(), contentType: v.string(), contentId: v.optional(v.string()), inline: v.boolean(), size: v.number(), blob: blobRef })),
  labels: v.array(v.string()),
  system: v.array(v.string()),
  unread: v.optional(v.boolean()),
  starred: v.boolean(),
  listId: v.optional(v.string()),
});
export type Imported = typeof importedMessage.type;

function view(i: Doc<"imports">) {
  return { id: i._id, name: i.name, format: i.format, size: i.size, fingerprint: i.fingerprint, placeIn: i.placeIn, status: i.status, offset: i.offset, imported: i.imported, duplicates: i.duplicates, failed: i.failed, error: i.error ?? null, startedAt: i.startedAt, updatedAt: i.updatedAt };
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    return (await ctx.db.query("imports").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(20)).map(view);
  },
});

/** Starts an import, or picks up the unfinished one for the same file. */
export const start = mutation({
  args: { sessionToken: v.string(), name: v.string(), format: v.union(v.literal("mbox"), v.literal("eml")), size: v.number(), fingerprint: v.string(), placeIn: v.union(v.literal("archive"), v.literal("inbox")) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const prior = (await ctx.db.query("imports").withIndex("by_fingerprint", (i) => i.eq("userId", userId).eq("fingerprint", a.fingerprint)).collect()).find((x) => x.status !== "done");
    const now = Date.now();
    if (prior) {
      await ctx.db.patch(prior._id, { status: "running", error: undefined, updatedAt: now });
      return view({ ...prior, status: "running" });
    }
    const id = await ctx.db.insert("imports", { userId, name: a.name.slice(0, 200), format: a.format, size: a.size, fingerprint: a.fingerprint, placeIn: a.placeIn, status: "running", offset: 0, imported: 0, duplicates: 0, failed: 0, startedAt: now, updatedAt: now });
    return view((await ctx.db.get(id))!);
  },
});

export const setStatus = mutation({
  args: { sessionToken: v.string(), importId: v.id("imports"), status: v.union(v.literal("paused"), v.literal("done"), v.literal("failed")), error: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const i = await ctx.db.get(a.importId);
    if (!i || i.userId !== userId) fail("That import is gone.");
    await ctx.db.patch(i._id, { status: a.status, error: a.error?.slice(0, 300), updatedAt: Date.now() });
  },
});

export const remove = mutation({
  args: { sessionToken: v.string(), importId: v.id("imports") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const i = await ctx.db.get(a.importId);
    if (i && i.userId === userId && i.status !== "running") await ctx.db.delete(i._id);
  },
});

/** Gmail-style folder info → where the thread goes. Without any, the import's choice. */
export function folderFor(m: { system: string[] }, out: boolean, placeIn: "archive" | "inbox"): Doc<"threads">["folder"] {
  const s = new Set(m.system);
  if (s.has("trash")) return "trash";
  if (s.has("spam")) return "spam";
  if (s.has("inbox")) return "inbox";
  if (s.size || out) return "archive";
  return placeIn;
}

/** Same input, same id: lets re-imports of mail without a Message-ID dedupe too. */
function syntheticId(m: Imported): string {
  const key = `${m.date}|${m.from?.address ?? ""}|${m.subject}|${m.text.slice(0, 200)}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  return `<imported-${m.date}-${h.toString(36)}@echomail.invalid>`;
}

export type StoreOptions = {
  placeIn: "archive" | "inbox";
  importId?: Id<"imports">; // an .mbox / .eml import
  resendId?: string; // fetched from Resend (convex/history.ts): also dedupes against live mail and EchoMail's own sends
  keepFiled?: boolean; // history: a thread you archived or set aside stays there (an .mbox import with Inbox labels brings it back)
};

/**
 * Stores one message from the past: threads it, files it and counts its people, without rules, forwards, the
 * Screener or new-mail state. Shared by file imports and Resend history.
 */
export async function storeImported(ctx: MutationCtx, userId: Id<"users">, opts: StoreOptions, m: Imported, mine: Map<string, Id<"addresses">>): Promise<"imported" | "duplicate"> {
  if (opts.resendId && (await ctx.db.query("messages").withIndex("by_resend", (i) => i.eq("resendId", opts.resendId)).first())) return "duplicate";
  const messageId = m.messageId ?? syntheticId(m);
  const dupe = await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", userId).eq("messageId", messageId)).first();
  if (dupe) return "duplicate";
  const from: Addr = m.from ?? { address: "unknown@unknown.invalid" };
  const out = mine.has(from.address);
  const recipients = [...m.to, ...m.cc, ...m.bcc];
  const addressId = out ? mine.get(from.address) : recipients.map((r) => mine.get(r.address)).find(Boolean);
  const folder = folderFor(m, out && !m.system.includes("inbox"), opts.placeIn);
  const unread = out ? false : (m.unread ?? false);
  const text = (m.text || (m.html ? htmlToText(m.html) : "")).slice(0, 200_000);
  const snippet = snippetOf(text);
  const subjectKey = normalizeSubject(m.subject);
  const visible = m.attachments.filter((a) => !a.inline);
  const now = Date.now();

  // Spam starts its own thread in Spam: it must not slip into (or pull down) a real conversation by subject.
  let t = folder === "spam" ? null : await findThread(ctx, { userId, addressId, references: m.references, inReplyTo: m.inReplyTo, subjectKey, date: m.date, from, to: m.to, cc: m.cc });
  let threadId: Id<"threads">;
  if (t) {
    threadId = t._id;
    const later = m.date >= t.lastMessageAt;
    // The most "active" place wins: anything in the inbox brings the whole thread there.
    const nextFolder = folder === "inbox" && !opts.keepFiled && (t.folder === "archive" || t.folder === "aside") ? "inbox" : t.folder;
    await ctx.db.patch(t._id, {
      folder: nextFolder,
      unread: t.unread || unread,
      starred: t.starred || m.starred,
      participants: out ? t.participants : mergeParticipants(t.participants, from),
      messageCount: t.messageCount + 1,
      attachmentCount: t.attachmentCount + visible.length,
      lastMessageAt: Math.max(t.lastMessageAt, m.date),
      ...(out ? { lastSentAt: Math.max(t.lastSentAt ?? 0, m.date) } : { lastInboundAt: Math.max(t.lastInboundAt ?? 0, m.date) }),
      ...(later ? { snippet, ...(out ? {} : { lastFromAddress: from.address }) } : {}),
      addressId: t.addressId ?? addressId,
      ...(m.labels.length ? { labels: [...new Set([...(t.labels ?? []), ...m.labels])].slice(0, 20) } : {}),
      ...(nextFolder === "trash" && t.folder !== "trash" ? { trashedAt: now } : {}),
    });
    if (nextFolder !== t.folder) for (const x of await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t!._id)).collect()) await ctx.db.patch(x._id, { folder: nextFolder });
    t = await ctx.db.get(t._id);
  } else {
    threadId = await ctx.db.insert("threads", {
      userId,
      addressId,
      subject: m.subject || "(no subject)",
      subjectKey,
      participantsKey: participantsKey([from, ...m.to, ...m.cc]),
      participants: [out ? (m.to[0] ?? from) : from],
      snippet,
      kind: guessKind({ from, subject: m.subject, headers: m.listId ? { "list-id": m.listId } : {} }),
      folder,
      starred: m.starred,
      unread,
      messageCount: 1,
      attachmentCount: visible.length,
      lastMessageAt: m.date,
      ...(out ? { lastSentAt: m.date } : { lastInboundAt: m.date, lastFromAddress: from.address }),
      ...(m.labels.length ? { labels: m.labels.slice(0, 20) } : {}),
      ...(folder === "trash" ? { trashedAt: now } : {}),
    });
    t = await ctx.db.get(threadId);
  }
  const msgId = await insertMessage(ctx, {
    userId,
    threadId,
    addressId,
    direction: out ? "out" : "in",
    messageId,
    inReplyTo: m.inReplyTo,
    references: m.references.slice(-50),
    from,
    to: m.to.slice(0, 100),
    cc: m.cc.slice(0, 100),
    bcc: m.bcc.slice(0, 100),
    replyTo: m.replyTo.slice(0, 10),
    recipientAddress: out ? from.address : recipients.find((r) => mine.has(r.address))?.address,
    subject: m.subject.slice(0, 998),
    date: m.date,
    snippet,
    text,
    html: m.html,
    bodyBlob: m.bodyBlob,
    fromAddress: from.address,
    fromDomain: domainOf(from.address),
    listId: m.listId,
    searchText: buildSearchText({ subject: m.subject, from, to: m.to, cc: m.cc, text, attachmentNames: visible.map((a) => a.filename) }),
    hasAttachments: visible.length > 0,
    folder: t!.folder,
    unread,
    starred: t!.starred,
    ...(opts.importId ? { importId: opts.importId } : {}),
    ...(opts.resendId ? { resendId: opts.resendId } : {}),
  });
  for (const a of m.attachments) {
    await ctx.db.insert("attachments", { userId, messageId: msgId, filename: a.filename.slice(0, 255) || "file", contentType: a.contentType.slice(0, 200), size: a.size, contentId: a.contentId, inline: a.inline, blob: a.blob, status: "stored", createdAt: now });
  }
  // Past correspondence counts, so these people skip the Screener.
  if (folder !== "spam") await touchContacts(ctx, userId, out ? recipients : [from], out ? "sent" : "received", m.date, new Set(mine.keys()));
  return "imported";
}

/** One batch from the desktop app. `offset` is where the next batch starts, saved for resuming. */
export const addBatch = mutation({
  args: { sessionToken: v.string(), importId: v.id("imports"), offset: v.number(), messages: v.array(importedMessage), failed: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const imp = await ctx.db.get(a.importId);
    if (!imp || imp.userId !== userId) fail("That import is gone.");
    if (a.messages.length > 200) fail("Too many messages in one batch.");
    for (const m of a.messages) {
      for (const at of m.attachments) {
        if (at.blob.kind === "r2" && !ownsUploadKey(userId, at.blob.key)) fail("That upload isn't yours.");
        if (at.blob.kind === "convex" && usingR2()) fail("That upload isn't yours.");
      }
      if (m.bodyBlob?.kind === "r2" && !ownsUploadKey(userId, m.bodyBlob.key)) fail("That upload isn't yours.");
      if (m.bodyBlob?.kind === "convex" && usingR2()) fail("That upload isn't yours.");
    }
    const mine = new Map((await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).map((x) => [x.address, x._id] as const));
    let imported = 0;
    let duplicates = 0;
    for (const m of a.messages) {
      if ((await storeImported(ctx, userId, { placeIn: imp.placeIn, importId: imp._id }, m, mine)) === "imported") imported++;
      else duplicates++;
    }
    await ctx.db.patch(imp._id, { offset: a.offset, imported: imp.imported + imported, duplicates: imp.duplicates + duplicates, failed: imp.failed + (a.failed ?? 0), updatedAt: Date.now() });
    return { imported, duplicates };
  },
});

/** Which of these Message-IDs are already stored, so the app skips uploading their files again. */
export const known = query({
  args: { sessionToken: v.string(), messageIds: v.array(v.string()) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const out: string[] = [];
    for (const id of a.messageIds.slice(0, 500)) {
      if (await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", userId).eq("messageId", id)).first()) out.push(id);
    }
    return out;
  },
});
