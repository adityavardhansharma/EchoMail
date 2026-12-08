// Drafts: compose, reply, reply all, forward. Autosaved as you type; sent by sendActions.send.
import { v } from "convex/values";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { bodyOf, insertMessage } from "./lib/messages";
import { addr, blobRef } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { canSend } from "./lib/domainState";
import {
  recipientsProblem,
  buildSearchText,
  forwardBlock,
  forwardSubject,
  formatAddress,
  normalizeSubject,
  participantsKey,
  quoteText,
  replyAllRecipients,
  replySubject,
  snippetOf,
  type Addr,
} from "./lib/mail";
import { deleteBlobInMutation, ownsUploadKey, usingR2 } from "./lib/storage";
import { verifyUploadReceipt } from "./lib/edgeBlob";
import { firstNameOf, withSignature } from "./lib/templates";
import { countDone, settingsFor } from "./settings";
import { touchContacts } from "./people";
import { canWriteFrom } from "./lib/team";

/** Resend accepts up to 40 MB per email after base64 encoding (≈ 30 MB of files). */
export const ATTACH_LIMIT_BYTES = 30 * 1024 * 1024;

const mode = v.union(v.literal("new"), v.literal("reply"), v.literal("replyAll"), v.literal("forward"));

async function ownedDraft(ctx: MutationCtx, userId: Id<"users">, draftId: Id<"drafts">) {
  const d = await ctx.db.get(draftId);
  if (!d || d.userId !== userId) fail("That draft is gone.");
  return d;
}

function view(d: Doc<"drafts">, atts: Doc<"attachments">[]) {
  return {
    id: d._id,
    mode: d.mode,
    threadId: d.threadId ?? null,
    replyToMessageId: d.replyToMessageId ?? null,
    fromAddressId: d.fromAddressId ?? null,
    fromAliasId: d.fromAliasId ?? null,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    body: d.body,
    sending: !!d.sending,
    error: d.error ?? null,
    updatedAt: d.updatedAt,
    sendAt: d.sendAt ?? null,
    sendKind: d.sendKind ?? null,
    followUpDays: d.followUpDays ?? null,
    attachments: atts.map((a) => ({ id: a._id, filename: a.filename, size: a.size, contentType: a.contentType })),
  };
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const ds = await ctx.db.query("drafts").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(200);
    return ds.map((d) => ({ id: d._id, to: d.to, subject: d.subject, snippet: snippetOf(d.body, 120), updatedAt: d.updatedAt, mode: d.mode, error: d.error ?? null, sendAt: d.sendAt ?? null, sendKind: d.sendKind ?? null }));
  },
});

export const get = query({
  args: { sessionToken: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const d = await ctx.db.get(a.draftId);
    if (!d || d.userId !== userId) return null;
    const atts = await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect();
    return view(d, atts);
  },
});

const list2 = (as: Addr[]) => as.map(formatAddress).join(", ");

/** Who a draft is sent as: one of the user's addresses, or an alias (whose own name is never shown). */
async function senderOf(ctx: QueryCtx, userId: Id<"users">, d: Doc<"drafts">) {
  if (d.fromAliasId) {
    const al = await ctx.db.get(d.fromAliasId);
    if (!al || al.userId !== userId || al.status !== "on") return null;
    const domain = await ctx.db.get(al.domainId);
    return { kind: "alias" as const, aliasId: al._id, addressId: al.toAddressId ?? null, address: al.address, displayName: null as string | null, domain, ownerId: userId };
  }
  const from = d.fromAddressId ? await ctx.db.get(d.fromAddressId) : null;
  if (!from) return null;
  // Someone else's address: only as an active member of its shared inbox. It sends through the owner's Resend.
  if (from.userId !== userId && !(await canWriteFrom(ctx, userId, from._id))) return null;
  const domain = await ctx.db.get(from.domainId);
  return { kind: "address" as const, aliasId: null, addressId: from._id, address: from.address, displayName: from.displayName ?? null, domain, ownerId: from.userId };
}

/** Starts (or reopens) a draft, prefilled for reply / reply all / forward. */
export const start = mutation({
  args: { sessionToken: v.string(), mode, messageId: v.optional(v.id("messages")), to: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Id<"drafts">> => {
    const userId = await requireUser(ctx, a.sessionToken);
    const mine = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const now = Date.now();
    const settings = await settingsFor(ctx, userId);
    const followUpDays = settings.followUpDays || undefined;
    if (a.mode === "new" || !a.messageId) {
      const from = mine[0];
      return ctx.db.insert("drafts", { userId, mode: "new", fromAddressId: from?._id, to: a.to ?? "", cc: "", bcc: "", subject: "", body: withSignature("", undefined, from?.signature), updatedAt: now, followUpDays });
    }
    const m = await ctx.db.get(a.messageId);
    if (!m || m.userId !== userId) fail("That message is gone.");
    // One open reply per thread and mode: reopen it instead of starting another.
    const existing = (await ctx.db.query("drafts").withIndex("by_thread", (i) => i.eq("threadId", m.threadId)).collect()).find(
      (d) => d.mode === a.mode && d.replyToMessageId === m._id && !d.sending,
    );
    if (existing) return existing._id;

    const fromAddressId = m.addressId ?? mine.find((x) => x.address === m.recipientAddress)?._id ?? mine[0]?._id;
    const fromLabel = m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address;
    const original = (await bodyOf(ctx, m)).text ?? m.snippet;
    let to = "";
    let cc = "";
    let subject = replySubject(m.subject);
    let body = `\n\n${quoteText({ fromLabel, date: m.date, text: original })}`;
    if (a.mode === "reply") {
      to = list2(m.direction === "out" ? m.to : m.replyTo.length ? m.replyTo : [m.from]);
    } else if (a.mode === "replyAll") {
      const r = replyAllRecipients({ from: m.from, replyTo: m.replyTo, to: m.to, cc: m.cc, mine: mine.map((x) => x.address) });
      to = list2(r.to);
      cc = list2(r.cc);
    } else {
      subject = forwardSubject(m.subject);
      body = `\n\n${forwardBlock({ from: m.from, to: m.to, date: m.date, subject: m.subject, text: original })}`;
    }
    // Mail that came in on an alias is answered from that alias.
    const viaAlias = m.aliasId ? await ctx.db.get(m.aliasId) : null;
    const fromAliasId = viaAlias && viaAlias.status === "on" ? viaAlias._id : undefined;
    const sig = fromAliasId ? undefined : mine.find((x) => x._id === fromAddressId)?.signature;
    const draftId = await ctx.db.insert("drafts", {
      userId,
      mode: a.mode,
      threadId: m.threadId,
      replyToMessageId: m._id,
      fromAddressId,
      fromAliasId,
      to,
      cc,
      bcc: "",
      subject,
      body: withSignature(body, undefined, sig),
      updatedAt: now,
      followUpDays,
    });
    if (a.mode === "forward") {
      const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
      for (const at of atts) {
        if (at.inline || at.status !== "stored" || !at.blob) continue;
        await ctx.db.insert("attachments", {
          userId,
          draftId,
          filename: at.filename,
          contentType: at.contentType,
          size: at.size,
          inline: false,
          blob: at.blob,
          status: "stored",
          copiedFrom: at.copiedFrom ?? at._id,
          createdAt: now,
        });
      }
    }
    return draftId;
  },
});

/** Autosave. Only the fields given change. */
export const save = mutation({
  args: {
    sessionToken: v.string(),
    draftId: v.id("drafts"),
    fromAddressId: v.optional(v.id("addresses")),
    fromAliasId: v.optional(v.union(v.id("aliases"), v.null())),
    to: v.optional(v.string()),
    cc: v.optional(v.string()),
    bcc: v.optional(v.string()),
    subject: v.optional(v.string()),
    body: v.optional(v.string()),
    followUpDays: v.optional(v.number()),
  },
  handler: async (ctx, { sessionToken, draftId, ...fields }) => {
    const userId = await requireUser(ctx, sessionToken);
    const d = await ownedDraft(ctx, userId, draftId);
    if (d.sending || d.sendAt) return;
    if (fields.fromAddressId) {
      const a = await ctx.db.get(fields.fromAddressId);
      if (!a || (a.userId !== userId && !(await canWriteFrom(ctx, userId, a._id)))) fail("You can't send from that address.");
    }
    if (fields.fromAliasId) {
      const al = await ctx.db.get(fields.fromAliasId);
      if (!al || al.userId !== userId || al.status !== "on") fail("You can't send from that alias.");
    }
    // Picking an address clears the alias; picking an alias keeps the address for the signature fallback.
    const fromAliasId = fields.fromAliasId === null ? undefined : (fields.fromAliasId ?? (fields.fromAddressId ? undefined : d.fromAliasId));
    delete (fields as { fromAliasId?: unknown }).fromAliasId;
    if (fields.followUpDays !== undefined) fields.followUpDays = Math.max(0, Math.min(60, Math.round(fields.followUpDays)));
    for (const k of ["to", "cc", "bcc"] as const) if ((fields[k]?.length ?? 0) > 20_000) fail("That recipient list is too long.");
    if ((fields.subject?.length ?? 0) > 998) fail("That subject is too long.");
    if ((fields.body?.length ?? 0) > 400_000) fail("That message is too long.");
    await ctx.db.patch(d._id, { ...fields, fromAliasId, error: undefined, updatedAt: Date.now() });
  },
});

async function removeDraftAttachment(ctx: MutationCtx, at: Doc<"attachments">): Promise<string | null> {
  await ctx.db.delete(at._id);
  if (at.copiedFrom || !at.blob) return null;
  return deleteBlobInMutation(ctx, at.blob);
}

export const discard = mutation({
  args: { sessionToken: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await ctx.db.get(a.draftId);
    if (!d || d.userId !== userId || d.sending) return;
    if (d.sendJob) await ctx.scheduler.cancel(d.sendJob);
    const keys: string[] = [];
    for (const at of await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect()) {
      const k = await removeDraftAttachment(ctx, at);
      if (k) keys.push(k);
    }
    await ctx.db.delete(d._id);
    if (keys.length) await ctx.scheduler.runAfter(0, internal.maintenance.deleteR2Keys, { keys });
  },
});

async function attachBlob(
  ctx: MutationCtx,
  userId: Id<"users">,
  a: { draftId: Id<"drafts">; blob: { kind: "r2"; key: string } | { kind: "convex"; storageId: Id<"_storage"> }; filename: string; size: number; contentType: string },
) {
  const d = await ownedDraft(ctx, userId, a.draftId);
  if (!Number.isInteger(a.size) || a.size <= 0 || a.size > ATTACH_LIMIT_BYTES) fail("That file size looks wrong.");
  if (a.blob.kind === "r2" && !ownsUploadKey(userId, a.blob.key)) fail("That upload isn't yours.");
  if (a.blob.kind === "convex" && usingR2()) fail("That upload isn't yours.");
  const current = await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect();
  const total = current.reduce((s, x) => s + x.size, 0) + a.size;
  if (total > ATTACH_LIMIT_BYTES) fail("Attachments can add up to 30 MB per email.");
  const id = await ctx.db.insert("attachments", {
    userId,
    draftId: d._id,
    filename: a.filename.replace(/[\\/\r\n]/g, "_").slice(0, 255) || "file",
    contentType: a.contentType.slice(0, 200) || "application/octet-stream",
    size: a.size,
    inline: false,
    blob: a.blob,
    status: "stored",
    createdAt: Date.now(),
  });
  await ctx.db.patch(d._id, { updatedAt: Date.now() });
  return id;
}

/** After the app uploaded a file to the target from attachments.uploadTarget. */
export const attach = mutation({
  args: { sessionToken: v.string(), draftId: v.id("drafts"), blob: blobRef, filename: v.string(), size: v.number(), contentType: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    return attachBlob(ctx, userId, a);
  },
});

export const attachInternal = internalMutation({
  args: { userId: v.id("users"), draftId: v.id("drafts"), blob: blobRef, filename: v.string(), size: v.number(), contentType: v.string() },
  handler: async (ctx, { userId, ...rest }) => attachBlob(ctx, userId, rest),
});

/** Attaches a file uploaded directly to the Cloudflare R2 Worker using its HMAC-signed receipt (0 Node actions, 0 R2 HEAD). */
export const attachReceipt = mutation({
  args: {
    sessionToken: v.string(),
    draftId: v.id("drafts"),
    filename: v.string(),
    receipt: v.object({ key: v.string(), size: v.number(), contentType: v.string(), exp: v.number(), sig: v.string() }),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    if (!ownsUploadKey(userId, a.receipt.key)) fail("That upload isn't yours.");
    if (!(await verifyUploadReceipt(a.receipt))) fail("Upload receipt is invalid or expired.");
    return attachBlob(ctx, userId, {
      draftId: a.draftId,
      blob: { kind: "r2", key: a.receipt.key },
      filename: a.filename,
      size: a.receipt.size,
      contentType: a.receipt.contentType,
    });
  },
});

export const detach = mutation({
  args: { sessionToken: v.string(), attachmentId: v.id("attachments") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const at = await ctx.db.get(a.attachmentId);
    if (!at || at.userId !== userId || !at.draftId) return;
    const k = await removeDraftAttachment(ctx, at);
    if (k) await ctx.scheduler.runAfter(0, internal.maintenance.deleteR2Keys, { keys: [k] });
  },
});

// ---------- internal: sending ----------

export const forSend = internalQuery({
  args: { userId: v.id("users"), draftId: v.id("drafts") },
  handler: async (ctx, { userId, draftId }) => {
    const d = await ctx.db.get(draftId);
    if (!d || d.userId !== userId) return null;
    const sender = await senderOf(ctx, userId, d);
    const domain = sender?.domain ?? null;
    const original = d.replyToMessageId ? await ctx.db.get(d.replyToMessageId) : null;
    const atts = await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect();
    const user = await ctx.db.get(userId);
    const ownerId = sender?.ownerId ?? userId;
    return {
      draft: d,
      ownerId,
      from: sender ? { addressId: sender.addressId, aliasId: sender.aliasId, address: sender.address, displayName: sender.displayName } : null,
      domainName: domain?.name ?? null,
      domainCanSend: domain ? canSend(domain) : false,
      original: original && original.userId === ownerId ? { messageId: original.messageId, references: original.references, threadId: original.threadId } : null,
      attachments: atts.map((x) => ({ id: x._id, filename: x.filename, contentType: x.contentType, size: x.size, blob: x.blob ?? null })),
      username: user?.username ?? "",
    };
  },
});

export const setSending = internalMutation({
  args: { draftId: v.id("drafts"), sending: v.boolean(), error: v.optional(v.string()), clearSchedule: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const d = await ctx.db.get(a.draftId);
    if (!d) return false;
    if (a.sending && d.sending) return false; // already on its way
    await ctx.db.patch(d._id, { sending: a.sending, error: a.error, ...(a.clearSchedule ? { sendAt: undefined, sendJob: undefined, sendKind: undefined } : {}) });
    return true;
  },
});

export const ownerOf = internalQuery({
  args: { draftId: v.id("drafts") },
  handler: async (ctx, { draftId }) => (await ctx.db.get(draftId))?.userId ?? null,
});

export const clearScheduleInternal = internalMutation({
  args: { userId: v.id("users"), draftId: v.id("drafts") },
  handler: async (ctx, a) => {
    const d = await ctx.db.get(a.draftId);
    if (!d || d.userId !== a.userId || !d.sendAt) return;
    if (d.sendJob) await ctx.scheduler.cancel(d.sendJob);
    await ctx.db.patch(d._id, { sendAt: undefined, sendJob: undefined, sendKind: undefined });
  },
});

/**
 * Send: held for the undo window (Settings › undo seconds), or until a chosen time.
 * Checks what it can up front so mistakes show before the window starts.
 */
export const queueSend = mutation({
  args: { sessionToken: v.string(), draftId: v.id("drafts"), at: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await ownedDraft(ctx, userId, a.draftId);
    if (d.sending) fail("This message is already sending.");
    const from = await senderOf(ctx, userId, d);
    if (!from) fail("Pick an address to send from.");
    const domain = from.domain;
    if (!domain || !canSend(domain)) fail(`${domain?.name ?? "That domain"} can't send yet. Finish its DNS records under Domains.`);
    const problem = recipientsProblem(d.to, d.cc, d.bcc);
    if (problem) fail(problem);
    const now = Date.now();
    if (a.at !== undefined && (a.at < now + 30_000 || a.at > now + 365 * 86_400_000)) fail("Pick a time between a minute from now and a year out.");
    if (d.sendJob) await ctx.scheduler.cancel(d.sendJob);
    const undo = (await settingsFor(ctx, userId)).undoSeconds;
    const sendAt = a.at ?? now + undo * 1000;
    const sendJob = await ctx.scheduler.runAt(sendAt, internal.sendActions.deliver, { draftId: d._id });
    await ctx.db.patch(d._id, { sendAt, sendJob, sendKind: a.at !== undefined ? "later" : "undo", error: undefined });
    return { sendAt, kind: a.at !== undefined ? ("later" as const) : ("undo" as const) };
  },
});

/** Z during the undo window, or Cancel on a scheduled message: back to an editable draft. */
export const cancelSend = mutation({
  args: { sessionToken: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await ctx.db.get(a.draftId);
    if (!d || d.userId !== userId) return { ok: false as const, error: "Too late: it was already sent." };
    if (d.sending) return { ok: false as const, error: "Too late: it's already on its way." };
    if (d.sendJob) await ctx.scheduler.cancel(d.sendJob);
    await ctx.db.patch(d._id, { sendAt: undefined, sendJob: undefined, sendKind: undefined });
    return { ok: true as const };
  },
});

/** The sent copy: stored and searchable like received mail. Moves the draft's attachments onto it. */
export const insertSent = internalMutation({
  args: {
    userId: v.id("users"),
    draftId: v.id("drafts"),
    addressId: v.optional(v.id("addresses")),
    aliasId: v.optional(v.id("aliases")),
    sentBy: v.optional(v.id("users")), // a shared-inbox member; userId is then the owner
    resendId: v.string(),
    messageId: v.string(),
    inReplyTo: v.optional(v.string()),
    references: v.array(v.string()),
    from: addr,
    to: v.array(addr),
    cc: v.array(addr),
    bcc: v.array(addr),
    subject: v.string(),
    text: v.string(),
    html: v.string(),
    followUpDays: v.optional(v.number()),
  },
  handler: async (ctx, m) => {
    const now = Date.now();
    const followUpAt = m.followUpDays ? now + m.followUpDays * 86_400_000 : undefined;
    const d = await ctx.db.get(m.draftId);
    const atts = d ? await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect() : [];
    let thread = d?.threadId ? await ctx.db.get(d.threadId) : null;
    if (thread && thread.userId !== m.userId) thread = null;
    const snippet = snippetOf(m.text);
    let threadId: Id<"threads">;
    if (thread) {
      threadId = thread._id;
      await ctx.db.patch(thread._id, {
        snippet,
        participants: [m.from, ...thread.participants.filter((p) => p.address !== m.from.address)].slice(0, 6),
        messageCount: thread.messageCount + 1,
        attachmentCount: thread.attachmentCount + atts.length,
        lastMessageAt: now,
        lastSentAt: now,
        unread: false,
        followUpAt,
        noReply: undefined,
        bounced: undefined,
        // A team reply means the team now waits on the customer.
        ...(m.sentBy && (thread.teamStatus ?? "open") === "open" ? { teamStatus: "pending" as const } : {}),
        // Replying clears it from Reply later.
        ...(thread.folder === "later" ? { folder: "archive" as const } : {}),
      });
      if (thread.folder === "later") {
        for (const x of await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", thread!._id)).collect()) await ctx.db.patch(x._id, { folder: "archive" });
        await countDone(ctx, m.userId, 1);
      }
    } else {
      // A new conversation is filed (not in the inbox) and shows under Sent.
      threadId = await ctx.db.insert("threads", {
        userId: m.userId,
        addressId: m.addressId,
        subject: m.subject || "(no subject)",
        subjectKey: normalizeSubject(m.subject),
        participantsKey: participantsKey([m.from, ...m.to, ...m.cc]),
        participants: [m.from],
        snippet,
        kind: "person",
        folder: "archive",
        starred: false,
        unread: false,
        messageCount: 1,
        attachmentCount: atts.length,
        lastMessageAt: now,
        lastSentAt: now,
        followUpAt,
        ...(m.aliasId ? { aliasId: m.aliasId } : {}),
      });
    }
    thread = await ctx.db.get(threadId);
    if (m.aliasId) {
      const al = await ctx.db.get(m.aliasId);
      if (al) await ctx.db.patch(al._id, { sent: al.sent + 1, lastAt: now });
    }
    const { draftId: _d, followUpDays: _f, sentBy, ...rest } = m;
    const msgId = await insertMessage(ctx, {
      ...rest,
      threadId,
      direction: "out",
      replyTo: [],
      recipientAddress: m.from.address,
      date: now,
      snippet,
      fromAddress: m.from.address,
      fromDomain: m.from.address.split("@")[1],
      searchText: buildSearchText({ subject: m.subject, from: m.from, to: m.to, cc: m.cc, text: m.text, attachmentNames: atts.map((a) => a.filename) }),
      hasAttachments: atts.length > 0,
      folder: thread!.folder,
      unread: false,
      starred: thread!.starred,
      ...(sentBy ? { sentBy } : {}),
    });
    for (const at of atts) await ctx.db.patch(at._id, { draftId: undefined, messageId: msgId, userId: m.userId });
    const mine = new Set((await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect()).map((a) => a.address));
    await touchContacts(ctx, m.userId, [...m.to, ...m.cc, ...m.bcc], "sent", now, mine);
    if (d) await ctx.db.delete(d._id);
    return threadId;
  },
});
