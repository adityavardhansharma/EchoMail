// Fixing threads by hand: rename one for yourself, merge two that belong together, split one that wandered off topic.
// Every change here can be taken back: a merge remembers the thread it absorbed, a split is undone by merging.
import { v } from "convex/values";
import { query, type MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { normalizeSubject, participantsKey, type Addr } from "./lib/mail";
import { row } from "./mail";

async function owned(ctx: MutationCtx, userId: Id<"users">, id: Id<"threads">) {
  const t = await ctx.db.get(id);
  if (!t || t.userId !== userId) fail("That thread is gone.");
  return t!;
}

/** Rebuilds a thread's counts, snippet and people from its messages. Reactions don't count as messages. */
export async function recomputeThread(ctx: MutationCtx, threadId: Id<"threads">) {
  const t = await ctx.db.get(threadId);
  if (!t) return;
  const msgs = (await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", threadId)).collect()).filter((m) => !m.reaction);
  if (!msgs.length) return;
  let attachmentCount = 0;
  for (const m of msgs) if (m.hasAttachments) attachmentCount += (await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect()).filter((a) => !a.inline).length;
  const last = msgs[msgs.length - 1];
  const inbound = msgs.filter((m) => m.direction === "in");
  const sent = msgs.filter((m) => m.direction === "out");
  const people: Addr[] = [];
  for (const m of [...msgs].reverse()) if (!people.some((p) => p.address === m.from.address)) people.push(m.from);
  await ctx.db.patch(threadId, {
    messageCount: msgs.length,
    attachmentCount,
    lastMessageAt: last.date,
    lastInboundAt: inbound.length ? inbound[inbound.length - 1].date : undefined,
    lastSentAt: sent.length ? sent[sent.length - 1].date : undefined,
    snippet: last.snippet,
    participants: people.slice(0, 6),
    participantsKey: participantsKey(msgs.flatMap((m) => [m.from, ...m.to, ...m.cc])),
    unread: msgs.some((m) => m.unread),
  });
}

/** Moves messages into a thread, taking on its folder, star and read state. */
async function moveMessages(ctx: MutationCtx, ids: Id<"messages">[], into: Doc<"threads">) {
  for (const id of ids) {
    const m = await ctx.db.get(id);
    if (m) await ctx.db.patch(id, { threadId: into._id, folder: into.folder, starred: into.starred });
  }
}

/** Notes, drafts, presence and broadcasts that pointed at one thread now point at another. */
async function repoint(ctx: MutationCtx, userId: Id<"users">, from: Id<"threads">, to: Id<"threads">) {
  for (const n of await ctx.db.query("threadNotes").withIndex("by_thread", (i) => i.eq("threadId", from)).collect()) await ctx.db.patch(n._id, { threadId: to });
  for (const d of await ctx.db.query("drafts").withIndex("by_thread", (i) => i.eq("threadId", from)).collect()) await ctx.db.patch(d._id, { threadId: to });
  for (const p of await ctx.db.query("presence").withIndex("by_thread", (i) => i.eq("threadId", from)).collect()) await ctx.db.delete(p._id);
  for (const b of await ctx.db.query("broadcasts").withIndex("by_thread", (i) => i.eq("threadId", from)).collect()) {
    if (b.userId === userId) await ctx.db.patch(b._id, { threadId: to });
  }
}

/** A subject for yourself. Empty puts the real one back. Recipients never see it; replies keep the original. */
export const rename = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), subject: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const t = await owned(ctx, userId, a.threadId);
    const subject = a.subject.replace(/\s+/g, " ").trim().slice(0, 200);
    await ctx.db.patch(t._id, { customSubject: subject && subject !== t.subject ? subject : undefined });
    return { previous: t.customSubject ?? "" };
  },
});

/** Merges `fromId` into `intoId`. The absorbed thread is remembered so the merge can be undone. */
export const merge = mutation({
  args: { sessionToken: v.string(), intoId: v.id("threads"), fromId: v.id("threads"), remember: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    if (a.intoId === a.fromId) fail("That's the same thread.");
    const into = await owned(ctx, userId, a.intoId);
    const from = await owned(ctx, userId, a.fromId);
    const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", from._id)).collect();
    const { _id, _creationTime, ...snapshot } = from;
    const mergeId = a.remember === false ? null : await ctx.db.insert("threadMerges", { userId, intoId: into._id, from: snapshot, messageIds: msgs.map((m) => m._id), at: Date.now() });
    await moveMessages(ctx, msgs.map((m) => m._id), into);
    await repoint(ctx, userId, from._id, into._id);
    // Merges made into the absorbed thread now belong to the survivor, so they can still be separated.
    for (const old of await ctx.db.query("threadMerges").withIndex("by_into", (i) => i.eq("intoId", from._id)).collect()) await ctx.db.patch(old._id, { intoId: into._id });
    await ctx.db.patch(into._id, {
      labels: [...new Set([...(into.labels ?? []), ...(from.labels ?? [])])],
      starred: into.starred || from.starred,
      ...(mergeId ? { hasMerges: true } : {}),
    });
    await ctx.db.delete(from._id);
    await recomputeThread(ctx, into._id);
    return mergeId;
  },
});

/** Takes a merge back: the absorbed thread returns as it was, with its own messages. */
export const unmerge = mutation({
  args: { sessionToken: v.string(), mergeId: v.id("threadMerges") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const rec = await ctx.db.get(a.mergeId);
    if (!rec || rec.userId !== userId) fail("That merge was already taken back.");
    const into = await owned(ctx, userId, rec!.intoId);
    const snap = rec!.from as Omit<Doc<"threads">, "_id" | "_creationTime">;
    const back = await ctx.db.insert("threads", { ...snap, userId });
    const restored = await ctx.db.get(back);
    const ids: Id<"messages">[] = [];
    for (const id of rec!.messageIds) {
      const m = await ctx.db.get(id);
      if (m && m.threadId === into._id) ids.push(id);
    }
    await moveMessages(ctx, ids, restored!);
    await ctx.db.delete(rec!._id);
    const remaining = await ctx.db.query("threadMerges").withIndex("by_into", (i) => i.eq("intoId", into._id)).first();
    if (!remaining && into.hasMerges) await ctx.db.patch(into._id, { hasMerges: false });
    await recomputeThread(ctx, back);
    await recomputeThread(ctx, into._id);
    return back;
  },
});

/** Starts a new thread at this message: it and everything after it move over. */
export const split = mutation({
  args: { sessionToken: v.string(), messageId: v.id("messages") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const m = await ctx.db.get(a.messageId);
    if (!m || m.userId !== userId) fail("That message is gone.");
    const t = await owned(ctx, userId, m!.threadId);
    const allMsgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
    const msgs = allMsgs.filter((x) => !x.reaction);
    const moving = msgs.filter((x) => x.date >= m!.date);
    if (moving.length === msgs.length) fail("Pick a message after the first one.");
    const subject = m!.subject || t.subject;
    const { _id, _creationTime, customSubject: _c, hasMerges: _hm, ...base } = t;
    const fresh = await ctx.db.insert("threads", { ...base, subject, subjectKey: normalizeSubject(subject) });
    const created = await ctx.db.get(fresh);
    const movingIds = new Set(moving.map((x) => x._id));
    // Reactions follow the message they react to.
    const reactions = allMsgs.filter((x) => x.reaction && movingIds.has(x.reaction.targetId));
    await moveMessages(ctx, [...moving, ...reactions].map((x) => x._id), created!);
    await recomputeThread(ctx, t._id);
    await recomputeThread(ctx, fresh);
    return fresh;
  },
});

/** Merges into this thread that can still be taken back. */
export const merges = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const recs = await ctx.db.query("threadMerges").withIndex("by_into", (i) => i.eq("intoId", a.threadId)).collect();
    return recs.filter((r) => r.userId === userId).map((r) => ({ id: r._id, subject: (r.from as { subject: string }).subject, messages: r.messageIds.length, at: r.at }));
  },
});

/** Threads that probably belong with this one: the same people, or the same subject, newest first. */
export const candidates = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const t = await ctx.db.get(a.threadId);
    if (!t || t.userId !== userId) return [];
    const people = new Set(t.participants.map((p) => p.address.toLowerCase()));
    const found = new Map<string, { t: Doc<"threads">; why: string }>();
    for (const x of await ctx.db.query("threads").withIndex("by_subject", (i) => i.eq("userId", userId).eq("subjectKey", t.subjectKey)).order("desc").take(20))
      if (x._id !== t._id && t.subjectKey) found.set(x._id, { t: x, why: "same subject" });
    for (const p of [...people].slice(0, 4)) {
      const msgs = await ctx.db.query("messages").withIndex("by_from", (i) => i.eq("userId", userId).eq("fromAddress", p)).order("desc").take(40);
      for (const m of msgs) {
        if (m.threadId === t._id || found.has(m.threadId)) continue;
        const x = await ctx.db.get(m.threadId);
        if (x && x.folder !== "trash" && x.folder !== "spam") found.set(x._id, { t: x, why: "same people" });
      }
    }
    return [...found.values()]
      .sort((x, y) => (x.why === y.why ? y.t.lastMessageAt - x.t.lastMessageAt : x.why === "same subject" ? -1 : 1))
      .slice(0, 12)
      .map(({ t: x, why }) => ({ ...row(x), why }));
  },
});
