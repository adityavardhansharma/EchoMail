// Broadcasts: a block layout sent to a list (or a segment of it), now or at a chosen time.
// Each recipient gets their own email (personal variables, own unsubscribe link) through Resend's batch API.
// Delivery, opens, clicks, bounces and complaints come back through the webhook and fill the report.
// Replies land in the chosen inbox, threaded under one "broadcast" thread.
import { v } from "convex/values";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { insertMessage } from "./lib/messages";
import { broadcastBlock } from "./schema";
import { segmentV } from "./lists";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { canSend } from "./lib/domainState";
import { broadcastProblem, matchesSegment, segmentLabel, toBlock, type Segment } from "./lib/lists";
import { buildSearchText, normalizeSubject, participantsKey, snippetOf } from "./lib/mail";
import { settingsFor } from "./settings";

const ZERO = { delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, unsubscribed: 0, failed: 0 };
export const BATCH_SIZE = 100;

function view(b: Doc<"broadcasts">) {
  return {
    id: b._id,
    name: b.name,
    subject: b.subject,
    preheader: b.preheader ?? "",
    fromAddressId: b.fromAddressId ?? null,
    replyToAddressId: b.replyToAddressId ?? null,
    listId: b.listId ?? null,
    segment: b.segment ?? null,
    segmentLabel: segmentLabel(b.segment as Segment | undefined),
    blocks: b.blocks,
    status: b.status,
    isTemplate: !!b.isTemplate,
    sendAt: b.sendAt ?? null,
    sentAt: b.sentAt ?? null,
    recipients: b.recipients,
    sentCount: b.sentCount,
    stats: b.stats,
    threadId: b.threadId ?? null,
    error: b.error ?? null,
    updatedAt: b.updatedAt,
  };
}
export type BroadcastView = ReturnType<typeof view>;

async function owned(ctx: QueryCtx, userId: Id<"users">, id: Id<"broadcasts">) {
  const b = await ctx.db.get(id);
  if (!b || b.userId !== userId) fail("That broadcast is gone.");
  return b;
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const bs = await ctx.db.query("broadcasts").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(200);
    return Promise.all(bs.map(async (b) => ({ ...view(b), list: b.listId ? ((await ctx.db.get(b.listId))?.name ?? null) : null })));
  },
});

export const get = query({
  args: { sessionToken: v.string(), id: v.id("broadcasts") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const b = await ctx.db.get(a.id);
    return b && b.userId === userId ? view(b) : null;
  },
});

/** A blank broadcast, a copy of an earlier one, or one made from a template. */
export const create = mutation({
  args: { sessionToken: v.string(), from: v.optional(v.id("broadcasts")), blocks: v.optional(v.array(broadcastBlock)), name: v.optional(v.string()), subject: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const src = a.from ? await owned(ctx, userId, a.from) : null;
    const lists = await ctx.db.query("lists").withIndex("by_user", (i) => i.eq("userId", userId)).take(1);
    const addresses = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).take(1);
    const now = Date.now();
    return ctx.db.insert("broadcasts", {
      userId,
      name: a.name ?? (src ? (src.isTemplate ? src.name : `${src.name} (copy)`) : "Untitled broadcast"),
      subject: a.subject ?? src?.subject ?? "",
      preheader: src?.preheader,
      fromAddressId: src?.fromAddressId ?? addresses[0]?._id,
      replyToAddressId: src?.replyToAddressId ?? src?.fromAddressId ?? addresses[0]?._id,
      listId: src?.listId ?? lists[0]?._id,
      segment: src?.segment,
      blocks: a.blocks ?? src?.blocks ?? [{ type: "heading", text: "" }, { type: "text", text: "Hi {{firstName|there}},\n\n" }],
      status: "draft",
      recipients: 0,
      sentCount: 0,
      stats: ZERO,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const save = mutation({
  args: {
    sessionToken: v.string(),
    id: v.id("broadcasts"),
    name: v.optional(v.string()),
    subject: v.optional(v.string()),
    preheader: v.optional(v.string()),
    fromAddressId: v.optional(v.id("addresses")),
    replyToAddressId: v.optional(v.id("addresses")),
    listId: v.optional(v.id("lists")),
    segment: v.optional(v.union(segmentV, v.null())),
    blocks: v.optional(v.array(broadcastBlock)),
    isTemplate: v.optional(v.boolean()),
  },
  handler: async (ctx, { sessionToken, id, segment, ...f }) => {
    const userId = await requireUser(ctx, sessionToken);
    const b = await owned(ctx, userId, id);
    if (b.status !== "draft" && b.status !== "failed" && !b.isTemplate) fail("This broadcast was already sent or scheduled. Duplicate it to change it.");
    for (const addressId of [f.fromAddressId, f.replyToAddressId]) {
      if (!addressId) continue;
      const x = await ctx.db.get(addressId);
      if (!x || x.userId !== userId) fail("Pick one of your own addresses.");
    }
    if (f.listId) {
      const l = await ctx.db.get(f.listId);
      if (!l || l.userId !== userId) fail("That list is gone.");
    }
    if (f.blocks && f.blocks.length > 60) fail("Sixty blocks per broadcast is the limit.");
    if (f.blocks && JSON.stringify(f.blocks).length > 200_000) fail("That broadcast is too long.");
    await ctx.db.patch(b._id, {
      ...f,
      ...(f.name !== undefined ? { name: f.name.slice(0, 120) } : {}),
      ...(f.subject !== undefined ? { subject: f.subject.slice(0, 300) } : {}),
      ...(f.preheader !== undefined ? { preheader: f.preheader.slice(0, 200) || undefined } : {}),
      ...(segment !== undefined ? { segment: segment ?? undefined } : {}),
      updatedAt: Date.now(),
    });
  },
});

export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("broadcasts") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const b = await owned(ctx, userId, a.id);
    if (b.status === "sending") fail("Wait until it finishes sending.");
    if (b.sendJob) await ctx.scheduler.cancel(b.sendJob);
    const sends = await ctx.db.query("broadcastSends").withIndex("by_broadcast", (i) => i.eq("broadcastId", b._id)).take(4000);
    for (const s of sends) await ctx.db.delete(s._id);
    if (sends.length === 4000) fail("Large report: deleted 4,000 rows. Run Delete again to finish.");
    await ctx.db.delete(b._id);
  },
});

/** Everything that must hold before anything is sent. Returns the sender address. */
async function sendable(ctx: QueryCtx, userId: Id<"users">, b: Doc<"broadcasts">, forTest = false) {
  const settings = await settingsFor(ctx, userId);
  const problem = broadcastProblem({ subject: b.subject, blocks: b.blocks.map(toBlock), postalAddress: forTest ? (settings.postalAddress ?? "x") : settings.postalAddress });
  if (problem) fail(problem);
  const from = b.fromAddressId ? await ctx.db.get(b.fromAddressId) : null;
  if (!from || from.userId !== userId) fail("Pick an address to send from.");
  const domain = await ctx.db.get(from.domainId);
  if (!domain || !canSend(domain)) fail(`${domain?.name ?? "That domain"} can't send yet. Finish its DNS records under Domains.`);
  if (!forTest) {
    if (!b.listId) fail("Pick a list.");
    const list = await ctx.db.get(b.listId);
    if (!list || list.userId !== userId) fail("That list is gone.");
  }
  return { from, settings };
}

/** Send now, or at `at`. Recipients are fixed when sending starts (contacts who unsubscribe before then are skipped). */
export const schedule = mutation({
  args: { sessionToken: v.string(), id: v.id("broadcasts"), at: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const b = await owned(ctx, userId, a.id);
    if (b.isTemplate) fail("Templates aren't sent. Make a broadcast from it first.");
    if (b.status !== "draft" && b.status !== "failed") fail("This broadcast was already sent or scheduled.");
    await sendable(ctx, userId, b);
    const now = Date.now();
    if (a.at !== undefined && (a.at < now + 60_000 || a.at > now + 365 * 86_400_000)) fail("Pick a time between a minute from now and a year out.");
    const sendAt = a.at ?? now;
    // A failed broadcast resumes: only contacts still queued are sent.
    const resume = b.status === "failed" && !!(await ctx.db.query("broadcastSends").withIndex("by_broadcast", (i) => i.eq("broadcastId", b._id).eq("status", "queued")).first());
    const sendJob = resume ? await ctx.scheduler.runAt(sendAt, internal.broadcastActions.sendBatch, { broadcastId: b._id }) : await ctx.scheduler.runAt(sendAt, internal.broadcasts.prepare, { broadcastId: b._id, cursor: null });
    await ctx.db.patch(b._id, { status: resume ? "sending" : "scheduled", sendAt, sendJob, error: undefined, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.broadcastActions.ensureEvents, { userId });
    return { sendAt };
  },
});

export const cancel = mutation({
  args: { sessionToken: v.string(), id: v.id("broadcasts") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const b = await owned(ctx, userId, a.id);
    if (b.status !== "scheduled") fail(b.status === "sending" ? "It's already sending." : "It isn't scheduled.");
    if (b.sendJob) await ctx.scheduler.cancel(b.sendJob);
    await ctx.db.patch(b._id, { status: "draft", sendAt: undefined, sendJob: undefined, updatedAt: Date.now() });
  },
});

/** Throws the same sentence the app would show, for the Send test button. */
export const checkTest = internalQuery({
  args: { userId: v.id("users"), id: v.id("broadcasts") },
  handler: async (ctx, a) => {
    const b = await owned(ctx, a.userId, a.id);
    const { from, settings } = await sendable(ctx, a.userId, b, true);
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", a.userId)).unique();
    const sample = b.listId ? await ctx.db.query("listContacts").withIndex("by_list_status", (i) => i.eq("listId", b.listId!).eq("status", "subscribed")).first() : null;
    return { broadcast: b, from: { address: from.address, name: from.displayName ?? undefined }, postalAddress: settings.postalAddress ?? "(your postal address, set in Settings)", connectionId: conn?._id ?? null, sample: sample ? { email: sample.email, name: sample.name, fields: sample.fields } : null };
  },
});

// ---------- sending (internal) ----------

/** The thread replies collect under: one sent message with a Message-ID every recipient's email references. */
async function rootThread(ctx: MutationCtx, b: Doc<"broadcasts">, from: Doc<"addresses">) {
  const rootMessageId = `<bc-${b._id}@${from.address.split("@")[1]}>`;
  const inbox = (b.replyToAddressId && (await ctx.db.get(b.replyToAddressId))) || from;
  const list = b.listId ? await ctx.db.get(b.listId) : null;
  const now = Date.now();
  const sender = { name: from.displayName, address: from.address };
  const text = `Broadcast “${b.name}” to ${list?.name ?? "a list"} (${segmentLabel(b.segment as Segment | undefined)}). Replies from recipients collect in this thread.`;
  const threadId = await ctx.db.insert("threads", {
    userId: b.userId,
    addressId: inbox._id,
    subject: b.subject,
    subjectKey: normalizeSubject(b.subject),
    participantsKey: participantsKey([sender]),
    participants: [sender],
    snippet: snippetOf(text),
    kind: "person",
    folder: "archive",
    starred: false,
    unread: false,
    messageCount: 1,
    attachmentCount: 0,
    lastMessageAt: now,
    lastSentAt: now,
    broadcastId: b._id,
  });
  await insertMessage(ctx, {
    userId: b.userId,
    threadId,
    addressId: inbox._id,
    direction: "out",
    messageId: rootMessageId,
    references: [],
    from: sender,
    to: [{ name: list?.name, address: `list@${from.address.split("@")[1]}` }],
    cc: [],
    bcc: [],
    replyTo: [{ address: inbox.address }],
    recipientAddress: from.address,
    subject: b.subject,
    date: now,
    snippet: snippetOf(text),
    text,
    fromAddress: from.address,
    fromDomain: from.address.split("@")[1],
    searchText: buildSearchText({ subject: b.subject, from: sender, to: [], cc: [], text }),
    hasAttachments: false,
    folder: "archive",
    unread: false,
    starred: false,
  });
  return { threadId, rootMessageId };
}

/** Fixes the recipient list in chunks, then hands over to the sender. */
export const prepare = internalMutation({
  args: { broadcastId: v.id("broadcasts"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const b = await ctx.db.get(a.broadcastId);
    if (!b || (b.status !== "scheduled" && b.status !== "sending")) return;
    if (!b.listId || !b.fromAddressId) return void (await ctx.db.patch(b._id, { status: "failed", error: "Pick a list and a sender." }));
    if (a.cursor === null) {
      const from = await ctx.db.get(b.fromAddressId);
      if (!from) return void (await ctx.db.patch(b._id, { status: "failed", error: "The sending address is gone." }));
      const root = b.threadId ? { threadId: b.threadId, rootMessageId: b.rootMessageId } : await rootThread(ctx, b, from);
      await ctx.db.patch(b._id, { status: "sending", sendJob: undefined, ...root });
    }
    const page = await ctx.db.query("listContacts").withIndex("by_list_status", (i) => i.eq("listId", b.listId!).eq("status", "subscribed")).paginate({ numItems: 400, cursor: a.cursor });
    let added = 0;
    const now = Date.now();
    for (const c of page.page) {
      if (!matchesSegment(c, b.segment as Segment | undefined)) continue;
      await ctx.db.insert("broadcastSends", { userId: b.userId, broadcastId: b._id, contactId: c._id, email: c.email, status: "queued", at: now });
      added++;
    }
    const fresh = (await ctx.db.get(b._id))!;
    await ctx.db.patch(b._id, { recipients: fresh.recipients + added });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.broadcasts.prepare, { broadcastId: b._id, cursor: page.continueCursor });
    else if (fresh.recipients + added === 0) await ctx.db.patch(b._id, { status: "failed", error: "Nobody on the list matches. Check the segment." });
    else await ctx.scheduler.runAfter(0, internal.broadcastActions.sendBatch, { broadcastId: b._id });
  },
});

/** The next recipients still queued, with what's needed to render their emails. */
export const nextBatch = internalQuery({
  args: { broadcastId: v.id("broadcasts") },
  handler: async (ctx, { broadcastId }) => {
    const b = await ctx.db.get(broadcastId);
    if (!b || b.status !== "sending") return null;
    const sends = await ctx.db.query("broadcastSends").withIndex("by_broadcast", (i) => i.eq("broadcastId", b._id).eq("status", "queued")).take(BATCH_SIZE);
    const recipients = [];
    for (const s of sends) {
      const c = await ctx.db.get(s.contactId);
      // Unsubscribed since the list was fixed: skip quietly.
      recipients.push(c && c.status === "subscribed" ? { sendId: s._id, contactId: c._id, email: c.email, name: c.name, fields: c.fields } : { sendId: s._id, contactId: s.contactId, skip: true as const });
    }
    const from = b.fromAddressId ? await ctx.db.get(b.fromAddressId) : null;
    const replyTo = b.replyToAddressId ? await ctx.db.get(b.replyToAddressId) : from;
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", b.userId)).unique();
    const settings = await settingsFor(ctx, b.userId);
    return {
      broadcast: b,
      recipients,
      from: from ? { address: from.address, name: from.displayName ?? undefined } : null,
      replyTo: replyTo?.address ?? null,
      connectionId: conn?._id ?? null,
      postalAddress: settings.postalAddress ?? "",
    };
  },
});

export const markBatch = internalMutation({
  args: {
    broadcastId: v.id("broadcasts"),
    results: v.array(v.object({ sendId: v.id("broadcastSends"), resendId: v.optional(v.string()), error: v.optional(v.string()), skipped: v.optional(v.boolean()) })),
  },
  handler: async (ctx, a) => {
    const b = await ctx.db.get(a.broadcastId);
    if (!b) return { more: false };
    let sent = 0;
    let failed = 0;
    const now = Date.now();
    for (const r of a.results) {
      const s = await ctx.db.get(r.sendId);
      if (!s || s.status !== "queued") continue;
      if (r.skipped) {
        await ctx.db.delete(s._id);
        continue;
      }
      if (r.resendId) {
        await ctx.db.patch(s._id, { status: "sent", resendId: r.resendId, at: now });
        sent++;
      } else {
        await ctx.db.patch(s._id, { status: "failed", error: r.error?.slice(0, 200), at: now });
        failed++;
      }
    }
    const skipped = a.results.filter((r) => r.skipped).length;
    await ctx.db.patch(b._id, { sentCount: b.sentCount + sent, recipients: b.recipients - skipped, stats: { ...b.stats, failed: b.stats.failed + failed } });
    const more = !!(await ctx.db.query("broadcastSends").withIndex("by_broadcast", (i) => i.eq("broadcastId", b._id).eq("status", "queued")).first());
    if (!more) await ctx.db.patch(b._id, { status: "sent", sentAt: now });
    return { more };
  },
});

export const setFailed = internalMutation({
  args: { broadcastId: v.id("broadcasts"), error: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.patch(a.broadcastId, { status: "failed", error: a.error.slice(0, 300) });
  },
});

/** Resend webhook: delivered / opened / clicked / bounced / complained for one email. Other mail is ignored. */
export const applyEvent = internalMutation({
  args: { resendId: v.string(), type: v.string(), at: v.number(), transient: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const s = await ctx.db.query("broadcastSends").withIndex("by_resend", (i) => i.eq("resendId", a.resendId)).unique();
    if (!s) return false;
    const b = await ctx.db.get(s.broadcastId);
    const c = await ctx.db.get(s.contactId);
    const stats = b ? { ...b.stats } : null;
    const patch: Partial<Doc<"broadcastSends">> = {};
    const contact: Partial<Doc<"listContacts">> = {};
    if (a.type === "email.delivered" && s.status === "sent") {
      patch.status = "delivered";
      if (stats) stats.delivered++;
    } else if (a.type === "email.opened") {
      if (!s.openedAt) {
        patch.openedAt = a.at;
        if (stats) stats.opened++;
        if (c) contact.opens = c.opens + 1;
      }
      if (c) contact.lastActivityAt = a.at;
    } else if (a.type === "email.clicked") {
      if (!s.clickedAt) {
        patch.clickedAt = a.at;
        if (stats) stats.clicked++;
        if (c) contact.clicks = c.clicks + 1;
        // A click implies the email was opened, even when images were blocked.
        if (!s.openedAt) {
          patch.openedAt = a.at;
          if (stats) stats.opened++;
          if (c) contact.opens = (contact.opens ?? c.opens) + 1;
        }
      }
      if (c) contact.lastActivityAt = a.at;
    } else if (a.type === "email.bounced" && s.status !== "bounced") {
      patch.status = "bounced";
      if (stats) stats.bounced++;
      // Mailbox full and the like will retry; only hard bounces take someone off the list.
      if (c && !a.transient && c.status === "subscribed") contact.status = "bounced";
    } else if (a.type === "email.complained" && s.status !== "complained") {
      patch.status = "complained";
      if (stats) stats.complained++;
      if (c && c.status !== "complained") contact.status = "complained";
    }
    if (Object.keys(patch).length) await ctx.db.patch(s._id, patch);
    if (c && Object.keys(contact).length) await ctx.db.patch(c._id, contact);
    if (b && stats) await ctx.db.patch(b._id, { stats });
    return true;
  },
});

// ---------- reports ----------

export const report = query({
  args: { sessionToken: v.string(), id: v.id("broadcasts"), filter: v.optional(v.union(v.literal("all"), v.literal("opened"), v.literal("clicked"), v.literal("bounced"), v.literal("complained"), v.literal("failed"))) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const b = await ctx.db.get(a.id);
    if (!b || b.userId !== userId) return null;
    let sends = await ctx.db.query("broadcastSends").withIndex("by_broadcast", (i) => i.eq("broadcastId", b._id)).take(5000);
    const f = a.filter ?? "all";
    if (f === "opened") sends = sends.filter((s) => s.openedAt);
    else if (f === "clicked") sends = sends.filter((s) => s.clickedAt);
    else if (f !== "all") sends = sends.filter((s) => s.status === f);
    const thread = b.threadId ? await ctx.db.get(b.threadId) : null;
    return {
      broadcast: { ...view(b), list: b.listId ? ((await ctx.db.get(b.listId))?.name ?? null) : null },
      replies: thread ? thread.messageCount - 1 : 0,
      rows: sends.slice(0, 500).map((s) => ({ id: s._id, contactId: s.contactId, email: s.email, status: s.status, openedAt: s.openedAt ?? null, clickedAt: s.clickedAt ?? null, error: s.error ?? null, at: s.at })),
      total: sends.length,
    };
  },
});
