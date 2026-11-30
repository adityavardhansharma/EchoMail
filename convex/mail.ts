// Mail data: the inbox list, threads, triage and search. Everything here is local to Convex:
// no Resend calls, so the UI stays instant and Resend's rate limit is untouched.
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { addr, blobRef, folder as folderV, kind as kindV } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { domainOf, participantsKey, type Addr } from "./lib/mail";
import { matchesOperators, parseSearch } from "./lib/searchQuery";
import { deleteBlobInMutation } from "./lib/storage";

export type Box = "inbox" | "archive" | "trash" | "starred" | "sent";
const box = v.union(v.literal("inbox"), v.literal("archive"), v.literal("trash"), v.literal("starred"), v.literal("sent"));

const DAY = 86_400_000;
export const SUBJECT_FALLBACK_MS = 7 * DAY;
export const TRASH_DAYS = 30;

/** What the list needs per row; kept small so long inboxes stay fast. */
function row(t: Doc<"threads">) {
  return {
    id: t._id,
    subject: t.subject,
    snippet: t.snippet,
    participants: t.participants,
    kind: t.kind,
    folder: t.folder,
    starred: t.starred,
    unread: t.unread,
    messageCount: t.messageCount,
    attachmentCount: t.attachmentCount,
    lastMessageAt: t.lastMessageAt,
    addressId: t.addressId ?? null,
  };
}
export type ThreadRow = ReturnType<typeof row>;

function emptyPage() {
  return { page: [] as ThreadRow[], isDone: true, continueCursor: "" };
}

export const listThreads = query({
  args: { sessionToken: v.string(), box, addressId: v.optional(v.id("addresses")), paginationOpts: paginationOptsValidator },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return emptyPage();
    let q;
    if (a.box === "starred") {
      q = ctx.db.query("threads").withIndex("by_starred", (i) => i.eq("userId", userId).eq("starred", true));
    } else if (a.box === "sent") {
      q = ctx.db.query("threads").withIndex("by_sent", (i) => i.eq("userId", userId).gt("lastSentAt", 0));
    } else if (a.addressId) {
      const addressId = a.addressId;
      const f = a.box;
      q = ctx.db.query("threads").withIndex("by_address_folder", (i) => i.eq("userId", userId).eq("addressId", addressId).eq("folder", f));
    } else {
      const f = a.box;
      q = ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", userId).eq("folder", f));
    }
    let ordered = q.order("desc");
    if (a.box === "starred" || a.box === "sent") ordered = ordered.filter((x) => x.neq(x.field("folder"), "trash"));
    if ((a.box === "starred" || a.box === "sent") && a.addressId) ordered = ordered.filter((x) => x.eq(x.field("addressId"), a.addressId));
    const res = await ordered.paginate(a.paginationOpts);
    return { ...res, page: res.page.map(row) };
  },
});

/** Unread counts for the sidebar: All Inboxes plus each address; drafts count. */
export const counts = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return null;
    const unread = await ctx.db
      .query("threads")
      .withIndex("by_unread", (i) => i.eq("userId", userId).eq("folder", "inbox").eq("unread", true))
      .take(5000);
    const byAddress: Record<string, number> = {};
    for (const t of unread) if (t.addressId) byAddress[t.addressId] = (byAddress[t.addressId] ?? 0) + 1;
    const drafts = await ctx.db.query("drafts").withIndex("by_user", (i) => i.eq("userId", userId)).take(1000);
    const inboxAny = await ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", userId).eq("folder", "inbox")).first();
    return { inbox: unread.length, byAddress, drafts: drafts.length, inboxEmpty: !inboxAny };
  },
});

async function ownedThread(ctx: QueryCtx, userId: Id<"users">, threadId: Id<"threads">) {
  const t = await ctx.db.get(threadId);
  return t && t.userId === userId ? t : null;
}

export const thread = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const t = await ownedThread(ctx, userId, a.threadId);
    if (!t) return null;
    const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
    const allowed = new Set(
      (await ctx.db.query("imageAllow").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).map((x) => x.sender),
    );
    const messages = await Promise.all(
      msgs.map(async (m) => {
        const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
        return {
          id: m._id,
          direction: m.direction,
          from: m.from,
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          replyTo: m.replyTo,
          recipientAddress: m.recipientAddress ?? null,
          subject: m.subject,
          date: m.date,
          snippet: m.snippet,
          text: m.text ?? null,
          html: m.html ?? null,
          bodyInStorage: !!m.bodyBlob,
          auth: m.auth ?? null,
          unread: m.unread,
          imagesAllowed: allowed.has(m.from.address) || allowed.has(`@${domainOf(m.from.address)}`) || m.direction === "out",
          attachments: atts.map((x) => ({
            id: x._id,
            filename: x.filename,
            contentType: x.contentType,
            size: x.size,
            inline: x.inline,
            contentId: x.contentId ?? null,
            status: x.status,
          })),
        };
      }),
    );
    return { ...row(t), messages };
  },
});

/** For new-mail notifications: the newest inbound messages. */
export const latestInbound = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const recent = await ctx.db
      .query("messages")
      .withIndex("by_user_date", (i) => i.eq("userId", userId))
      .order("desc")
      .filter((x) => x.eq(x.field("direction"), "in"))
      .take(10);
    return recent.map((m) => ({ id: m._id, threadId: m.threadId, from: m.from, subject: m.subject, date: m.date, addressId: m.addressId ?? null }));
  },
});

export const search = query({
  args: { sessionToken: v.string(), q: v.string(), addressId: v.optional(v.id("addresses")) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return { results: [], errors: [], scanned: 0 };
    const p = parseSearch(a.q);
    const folderFilter = p.in === "inbox" || p.in === "archive" || p.in === "trash" ? p.in : undefined;
    // alias: names one of my addresses — narrow by inbox when it matches exactly.
    let addressId = a.addressId;
    if (!addressId && p.alias.length === 1 && p.alias[0].includes("@")) {
      const found = await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", p.alias[0])).first();
      if (found && found.userId === userId) addressId = found._id;
    }
    let candidates: Doc<"messages">[];
    if (p.text) {
      candidates = await ctx.db
        .query("messages")
        .withSearchIndex("search", (s) => {
          let x = s.search("searchText", p.text).eq("userId", userId);
          if (folderFilter) x = x.eq("folder", folderFilter);
          if (addressId) x = x.eq("addressId", addressId);
          if (p.hasAttachment) x = x.eq("hasAttachments", true);
          return x;
        })
        .take(256);
    } else {
      let q = ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", userId)).order("desc");
      if (addressId) q = q.filter((x) => x.eq(x.field("addressId"), addressId));
      candidates = await q.take(2000);
    }
    const seen = new Set<string>();
    const hits: { threadId: Id<"threads">; messageId: Id<"messages">; snippet: string; date: number }[] = [];
    for (const m of candidates) {
      if (seen.has(m.threadId)) continue;
      if (!matchesOperators(p, { ...m, recipientAddress: m.recipientAddress })) continue;
      seen.add(m.threadId);
      hits.push({ threadId: m.threadId, messageId: m._id, snippet: m.snippet, date: m.date });
      if (hits.length >= 60) break;
    }
    const results = [];
    for (const h of hits) {
      const t = await ctx.db.get(h.threadId);
      if (t) results.push({ ...row(t), matchSnippet: h.snippet, matchDate: h.date });
    }
    return { results, errors: p.errors, scanned: candidates.length };
  },
});

// ---------- triage ----------

async function setThreadFields(ctx: MutationCtx, t: Doc<"threads">, patch: Partial<Pick<Doc<"threads">, "folder" | "unread" | "starred">>) {
  const now = Date.now();
  const threadPatch: Partial<Doc<"threads">> = { ...patch };
  if (patch.folder === "trash" && t.folder !== "trash") threadPatch.trashedAt = now;
  if (patch.folder && patch.folder !== "trash") threadPatch.trashedAt = undefined;
  await ctx.db.patch(t._id, threadPatch);
  const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
  for (const m of msgs) {
    const mp: Partial<Doc<"messages">> = {};
    if (patch.folder !== undefined && m.folder !== patch.folder) mp.folder = patch.folder;
    if (patch.starred !== undefined && m.starred !== patch.starred) mp.starred = patch.starred;
    if (patch.unread === false && m.unread) mp.unread = false;
    if (patch.unread === true && m === msgs[msgs.length - 1] && !m.unread) mp.unread = true;
    if (Object.keys(mp).length) await ctx.db.patch(m._id, mp);
  }
}

async function ownedThreads(ctx: MutationCtx, sessionToken: string, ids: Id<"threads">[]) {
  const userId = await requireUser(ctx, sessionToken);
  if (ids.length > 500) fail("Too many threads at once.");
  const out: Doc<"threads">[] = [];
  for (const id of ids) {
    const t = await ctx.db.get(id);
    if (t && t.userId === userId) out.push(t);
  }
  return out;
}

/** e = done (archive), # = trash, and back to the inbox. */
export const move = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), folder: folderV },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) await setThreadFields(ctx, t, { folder: a.folder });
    return ts.length;
  },
});

export const star = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), starred: v.boolean() },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) await setThreadFields(ctx, t, { starred: a.starred });
  },
});

export const setUnread = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), unread: v.boolean() },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) if (t.unread !== a.unread) await setThreadFields(ctx, t, { unread: a.unread });
  },
});

/** Permanently deletes threads that are already in the trash. */
export const deleteForever = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")) },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    const r2Keys: string[] = [];
    for (const t of ts) {
      if (t.folder !== "trash") fail("Only threads in the trash can be deleted for good.");
      r2Keys.push(...(await purgeThread(ctx, t)));
    }
    if (r2Keys.length) await ctx.scheduler.runAfter(0, internal.maintenance.deleteR2Keys, { keys: r2Keys });
    return ts.length;
  },
});

/** Always load remote images from this sender (exact address) or their whole domain (`@domain`). */
export const allowImages = mutation({
  args: { sessionToken: v.string(), sender: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const sender = a.sender.trim().toLowerCase();
    if (!sender || sender.length > 254) fail("That sender isn't valid.");
    const exists = await ctx.db.query("imageAllow").withIndex("by_user", (i) => i.eq("userId", userId).eq("sender", sender)).first();
    if (!exists) await ctx.db.insert("imageAllow", { userId, sender });
  },
});

// ---------- deletion (trash purge) ----------


/** Deletes a thread with its messages and attachments. Returns R2 keys for an action to delete. */
export async function purgeThread(ctx: MutationCtx, t: Doc<"threads">): Promise<string[]> {
  const keys: string[] = [];
  const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
  for (const m of msgs) {
    const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
    for (const at of atts) {
      const sharedBy = await ctx.db.query("attachments").withIndex("by_copied", (i) => i.eq("copiedFrom", at._id)).first();
      if (at.blob && !at.copiedFrom && !sharedBy) {
        const k = await deleteBlobInMutation(ctx, at.blob);
        if (k) keys.push(k);
      }
      if (sharedBy) await ctx.db.patch(sharedBy._id, { copiedFrom: undefined }); // ownership passes to the copy
      await ctx.db.delete(at._id);
    }
    if (m.bodyBlob) {
      const k = await deleteBlobInMutation(ctx, m.bodyBlob);
      if (k) keys.push(k);
    }
    await ctx.db.delete(m._id);
  }
  const drafts = await ctx.db.query("drafts").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
  for (const d of drafts) await ctx.db.patch(d._id, { threadId: undefined, replyToMessageId: undefined, mode: "new" });
  await ctx.db.delete(t._id);
  return keys;
}

export const purgeOldTrash = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, { now }) => {
    const cutoff = (now ?? Date.now()) - TRASH_DAYS * DAY;
    const old = await ctx.db.query("threads").withIndex("by_trashed", (i) => i.gt("trashedAt", 0).lt("trashedAt", cutoff)).take(25);
    const keys: string[] = [];
    for (const t of old) if (t.folder === "trash") keys.push(...(await purgeThread(ctx, t)));
    return { purged: old.length, keys, more: old.length === 25 };
  },
});

// ---------- ingest & send (internal) ----------

export const seen = internalQuery({
  args: { resendId: v.string() },
  handler: async (ctx, { resendId }) => (await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", resendId)).first())?.outcome ?? null,
});

export const markSeen = internalMutation({
  args: { resendId: v.string(), userId: v.id("users"), outcome: v.string() },
  handler: async (ctx, a) => {
    const existing = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", a.resendId)).first();
    if (existing) await ctx.db.patch(existing._id, { outcome: a.outcome, at: Date.now() });
    else await ctx.db.insert("inboundSeen", { ...a, at: Date.now() });
  },
});

/** Which of the user's inboxes a message is for (first match wins), and all their addresses. */
export const recipientInbox = internalQuery({
  args: { userId: v.id("users"), candidates: v.array(v.string()) },
  handler: async (ctx, { userId, candidates }) => {
    const mine = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const byAddr = new Map(mine.map((a) => [a.address, a]));
    for (const c of candidates) {
      const hit = byAddr.get(c.toLowerCase());
      if (hit) return { addressId: hit._id, address: hit.address };
    }
    return null;
  },
});

const attachmentIn = v.object({
  filename: v.string(),
  contentType: v.string(),
  size: v.number(),
  contentId: v.optional(v.string()),
  inline: v.boolean(),
  blob: v.optional(blobRef),
  status: v.union(v.literal("stored"), v.literal("failed")),
});

const messageIn = {
  userId: v.id("users"),
  addressId: v.optional(v.id("addresses")),
  recipientAddress: v.optional(v.string()),
  resendId: v.string(),
  messageId: v.string(),
  inReplyTo: v.optional(v.string()),
  references: v.array(v.string()),
  from: addr,
  to: v.array(addr),
  cc: v.array(addr),
  bcc: v.array(addr),
  replyTo: v.array(addr),
  subject: v.string(),
  subjectKey: v.string(),
  date: v.number(),
  snippet: v.string(),
  text: v.optional(v.string()),
  html: v.optional(v.string()),
  bodyBlob: v.optional(blobRef),
  auth: v.optional(v.object({ spf: v.optional(v.string()), dkim: v.optional(v.string()), dmarc: v.optional(v.string()) })),
  searchText: v.string(),
  kind: kindV,
  attachments: v.array(attachmentIn),
};

/** Finds the thread a message belongs to: by headers, then (within 7 days, same people) by subject. */
async function findThread(
  ctx: MutationCtx,
  m: { userId: Id<"users">; references: string[]; inReplyTo?: string; subjectKey: string; date: number; from: Addr; to: Addr[]; cc: Addr[] },
): Promise<Doc<"threads"> | null> {
  const ids = [...(m.inReplyTo ? [m.inReplyTo] : []), ...[...m.references].reverse()];
  for (const id of ids) {
    const hit = await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", m.userId).eq("messageId", id)).first();
    if (hit) {
      const t = await ctx.db.get(hit.threadId);
      if (t) return t;
    }
  }
  if (!m.subjectKey) return null;
  const key = participantsKey([m.from, ...m.to, ...m.cc]);
  const recent = await ctx.db
    .query("threads")
    .withIndex("by_subject", (i) => i.eq("userId", m.userId).eq("subjectKey", m.subjectKey).gte("lastMessageAt", m.date - SUBJECT_FALLBACK_MS))
    .order("desc")
    .take(10);
  return recent.find((t) => t.participantsKey === key) ?? null;
}

function mergeParticipants(existing: Addr[], add: Addr): Addr[] {
  return [add, ...existing.filter((p) => p.address !== add.address)].slice(0, 6);
}

/** Idempotent: a message with this Resend id or Message-ID is stored once. */
export const insertInbound = internalMutation({
  args: messageIn,
  handler: async (ctx, m): Promise<{ stored: boolean; threadId: Id<"threads"> | null }> => {
    const dupe = await ctx.db.query("messages").withIndex("by_resend", (i) => i.eq("resendId", m.resendId)).first();
    if (dupe) return { stored: false, threadId: dupe.threadId };
    const sameId = await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", m.userId).eq("messageId", m.messageId)).first();
    if (sameId && sameId.direction === "in" && sameId.addressId === m.addressId) return { stored: false, threadId: sameId.threadId };

    const visibleAtts = m.attachments.filter((a) => !a.inline);
    let t = await findThread(ctx, m);
    let threadId: Id<"threads">;
    if (t) {
      threadId = t._id;
      const later = m.date >= t.lastMessageAt;
      await ctx.db.patch(t._id, {
        // A new reply brings an archived thread back; trash stays trash.
        folder: t.folder === "archive" ? "inbox" : t.folder,
        unread: true,
        participants: mergeParticipants(t.participants, m.from),
        messageCount: t.messageCount + 1,
        attachmentCount: t.attachmentCount + visibleAtts.length,
        lastMessageAt: Math.max(t.lastMessageAt, m.date),
        lastInboundAt: Math.max(t.lastInboundAt ?? 0, m.date),
        ...(later ? { snippet: m.snippet } : {}),
        addressId: t.addressId ?? m.addressId,
      });
      if (t.folder === "archive") {
        const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t!._id)).collect();
        for (const x of msgs) await ctx.db.patch(x._id, { folder: "inbox" });
      }
      t = await ctx.db.get(t._id);
    } else {
      threadId = await ctx.db.insert("threads", {
        userId: m.userId,
        addressId: m.addressId,
        subject: m.subject || "(no subject)",
        subjectKey: m.subjectKey,
        participantsKey: participantsKey([m.from, ...m.to, ...m.cc]),
        participants: [m.from],
        snippet: m.snippet,
        kind: m.kind,
        folder: "inbox",
        starred: false,
        unread: true,
        messageCount: 1,
        attachmentCount: visibleAtts.length,
        lastMessageAt: m.date,
        lastInboundAt: m.date,
      });
      t = await ctx.db.get(threadId);
    }
    const { attachments, kind: _k, subjectKey: _s, ...msg } = m;
    const messageDocId = await ctx.db.insert("messages", {
      ...msg,
      threadId,
      direction: "in",
      hasAttachments: visibleAtts.length > 0,
      folder: t!.folder,
      unread: true,
      starred: t!.starred,
    });
    for (const a of attachments) await ctx.db.insert("attachments", { userId: m.userId, messageId: messageDocId, ...a, createdAt: Date.now() });
    return { stored: true, threadId };
  },
});
