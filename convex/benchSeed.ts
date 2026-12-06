// Seeding for scripts/bench (local backend only). Inert everywhere else: every function refuses unless the
// deployment has ECHOMAIL_BENCH=1, which is never set on production.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { emptyCounters, internalMutation, threadContribution, tidy } from "./functions";
import { insertMessage } from "./lib/messages";

function guard() {
  if (process.env.ECHOMAIL_BENCH !== "1") throw new Error("bench seeding is disabled on this deployment");
}

const filler = (n: number) => {
  const p = "<p style=\"color:#333;font:14px/1.5 Georgia\">The quick brown fox jumps over the lazy dog. Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>";
  return `<html><body><table width="600">${p.repeat(Math.max(1, Math.ceil(n / p.length)))}</table></body></html>`.slice(0, n);
};

/**
 * `threads` threads of `perThread` messages with `htmlBytes` of HTML each, in the inbox, half unread.
 * legacy=true stores them the way 0.3.x did (body and search text inline on the message), to compare.
 */
export const seed = internalMutation({
  args: { userId: v.id("users"), threads: v.number(), perThread: v.number(), htmlBytes: v.number(), legacy: v.boolean(), tag: v.string() },
  handler: async (ctx, a) => {
    guard();
    const now = Date.now();
    const html = filler(a.htmlBytes);
    const ids: Id<"threads">[] = [];
    for (let i = 0; i < a.threads; i++) {
      const from = { name: `Sender ${i}`, address: `sender${i}@bench.example` };
      const subject = `${a.tag} thread ${i}`;
      const threadId = await ctx.db.insert("threads", {
        userId: a.userId,
        subject,
        subjectKey: subject.toLowerCase(),
        participantsKey: from.address,
        participants: [from],
        snippet: "The quick brown fox jumps over the lazy dog.",
        kind: "newsletter",
        folder: "inbox",
        starred: false,
        unread: i % 2 === 0,
        messageCount: a.perThread,
        attachmentCount: 0,
        lastMessageAt: now - i * 60_000,
        lastInboundAt: now - i * 60_000,
        lastFromAddress: from.address,
      });
      ids.push(threadId);
      for (let j = 0; j < a.perThread; j++) {
        const base = {
          userId: a.userId,
          threadId,
          direction: "in" as const,
          messageId: `<${a.tag}-${i}-${j}@bench.example>`,
          references: [],
          from,
          to: [{ address: "me@bench.example" }],
          cc: [],
          bcc: [],
          replyTo: [],
          subject,
          date: now - i * 60_000 - (a.perThread - j) * 1000,
          snippet: "The quick brown fox jumps over the lazy dog.",
          fromAddress: from.address,
          fromDomain: "bench.example",
          hasAttachments: false,
          folder: "inbox" as const,
          unread: i % 2 === 0,
          starred: false,
        };
        const text = `${a.tag} quick brown fox ${i} ${j} `.repeat(40);
        const searchText = `${subject} ${from.name} ${text}`.slice(0, 16_000);
        if (a.legacy) await ctx.db.insert("messages", { ...base, html, text, searchText });
        else await insertMessage(ctx, { ...base, html, text, searchText });
      }
    }
    return ids;
  },
});

/** Removes the user's counters doc (so mail.counts takes the old scanning path) or rebuilds it from a scan. */
export const counters = internalMutation({
  args: { userId: v.id("users"), mode: v.union(v.literal("drop"), v.literal("rebuild")) },
  handler: async (ctx, a) => {
    guard();
    const doc = await ctx.db.query("userCounters").withIndex("by_user", (q) => q.eq("userId", a.userId)).unique();
    if (doc) await ctx.db.delete(doc._id);
    if (a.mode === "drop") return;
    const c = emptyCounters();
    for await (const t of ctx.db.query("threads").withIndex("by_folder", (q) => q.eq("userId", a.userId))) threadContribution(t, c, 1);
    await ctx.db.insert("userCounters", { userId: a.userId, ...tidy(c) });
  },
});

/** A received message as ingest builds it, for the burst benchmark. */
function inboundFor(userId: Id<"users">, tag: string, i: number) {
  const from = { name: `Burst ${i % 20}`, address: `burst${i % 20}@news${i % 5}.example` };
  const subject = `${tag} burst ${i}`;
  const text = `${tag} quick brown fox ${i} `.repeat(30);
  return {
    userId,
    resendId: `${tag}-${i}`,
    messageId: `<${tag}-${i}@bench.example>`,
    references: [],
    from,
    to: [{ address: "me@bench.example" }],
    cc: [],
    bcc: [],
    replyTo: [],
    subject,
    subjectKey: subject.toLowerCase(),
    date: Date.now() + i,
    snippet: text.slice(0, 140),
    text,
    html: filler(20_000),
    searchText: `${subject} ${from.name} ${text}`.slice(0, 16_000),
    kind: "newsletter" as const,
    attachments: [],
  };
}

/**
 * A burst of `n` received messages. batched: through the inbound queue, as ingest does now (one enqueue per
 * message, applied by the user's drain in batches). Otherwise: one insertInbound per message, all at once, as
 * ingest did before.
 */
export const burst = internalMutation({
  args: { userId: v.id("users"), n: v.number(), tag: v.string(), batched: v.boolean() },
  handler: async (ctx, a) => {
    guard();
    for (let i = 0; i < a.n; i++) {
      const message = inboundFor(a.userId, a.tag, i);
      if (a.batched) await ctx.scheduler.runAfter(0, internal.inbound.enqueue, { message, forwarded: 0 });
      else await ctx.scheduler.runAfter(0, internal.mail.insertInbound, message);
    }
  },
});
