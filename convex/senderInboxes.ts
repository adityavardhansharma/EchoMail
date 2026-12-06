// Sender inboxes: any sender (exact address or whole domain) as its own inbox in the sidebar.
// A saved filter over messages indexed by sender address and sender domain — no Resend calls.
import { v } from "convex/values";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { isSharedProvider } from "./lib/inboundSignals";
import { domainOf } from "./lib/mail";

const matchV = v.array(v.object({ kind: v.union(v.literal("address"), v.literal("domain")), value: v.string() }));
type Match = { kind: "address" | "domain"; value: string };
const SCAN = 3000;

async function messagesFor(ctx: QueryCtx, userId: Id<"users">, m: Match) {
  return m.kind === "address"
    ? ctx.db.query("messages").withIndex("by_from", (i) => i.eq("userId", userId).eq("fromAddress", m.value)).order("desc").take(SCAN)
    : ctx.db.query("messages").withIndex("by_from_domain", (i) => i.eq("userId", userId).eq("fromDomain", m.value)).order("desc").take(SCAN);
}

/** Threads with mail from any of the matches, newest first. */
export async function threadsFor(ctx: QueryCtx, userId: Id<"users">, match: Match[], limit = 300): Promise<Doc<"threads">[]> {
  const ids = new Set<Id<"threads">>();
  for (const m of match) for (const msg of await messagesFor(ctx, userId, m)) ids.add(msg.threadId);
  const threads: Doc<"threads">[] = [];
  for (const id of ids) {
    const t = await ctx.db.get(id);
    if (t && t.folder !== "trash" && t.folder !== "spam" && t.folder !== "screener") threads.push(t);
  }
  return threads.sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, limit);
}

export function matchesSender(match: Match[], address: string): boolean {
  const a = address.toLowerCase();
  const d = domainOf(a);
  return match.some((m) => (m.kind === "address" ? m.value === a : m.value === d));
}

function normalize(match: Match[]): Match[] {
  const out: Match[] = [];
  for (const m of match) {
    const value = m.value.trim().toLowerCase().replace(/^@/, "");
    if (!value) continue;
    if (m.kind === "domain") {
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) fail(`${value} isn't a domain.`);
      if (isSharedProvider(value)) fail(`${value} is shared by many people. Match the full address instead.`);
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail(`${value} isn't an email address.`);
    if (!out.some((x) => x.kind === m.kind && x.value === value)) out.push({ kind: m.kind, value });
  }
  if (!out.length) fail("Add at least one address or domain.");
  return out;
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const all = await ctx.db.query("senderInboxes").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const out = [];
    for (const s of all) {
      const ts = await threadsFor(ctx, userId, s.match, 500);
      out.push({ id: s._id, name: s.name, match: s.match, keepInInbox: s.keepInInbox, includeReplies: s.includeReplies, unread: ts.filter((t) => t.unread && t.folder === "inbox").length });
    }
    return out;
  },
});

/** "112 emails from 6 people" before creating. */
export const preview = query({
  args: { sessionToken: v.string(), address: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const address = a.address.toLowerCase();
    const domain = domainOf(address);
    const byAddr = await messagesFor(ctx, userId, { kind: "address", value: address });
    const shared = isSharedProvider(domain);
    const byDomain = shared ? [] : await messagesFor(ctx, userId, { kind: "domain", value: domain });
    const people = new Map<string, string>();
    for (const m of byDomain) people.set(m.from.address, m.from.name?.split(/\s+/)[0] ?? m.from.address.split("@")[0]);
    const name = byAddr[0]?.from.name ?? null;
    return {
      address,
      domain,
      shared,
      name,
      company: domain.split(".").slice(-2, -1)[0]?.replace(/^\w/, (c) => c.toUpperCase()) ?? domain,
      addressCount: byAddr.length,
      domainCount: byDomain.length,
      people: [...people.values()],
      capped: byAddr.length >= SCAN || byDomain.length >= SCAN,
    };
  },
});

export const threads = query({
  args: { sessionToken: v.string(), id: v.id("senderInboxes") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const s = await ctx.db.get(a.id);
    if (!s || s.userId !== userId) return null;
    let ts = await threadsFor(ctx, userId, s.match);
    if (!s.includeReplies) ts = ts.filter((t) => !t.lastFromAddress || matchesSender(s.match, t.lastFromAddress));
    return ts.map((t) => ({
      id: t._id,
      subject: t.customSubject ?? t.subject,
      realSubject: t.customSubject ? t.subject : null,
      bounced: !!t.bounced,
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
      labels: t.labels ?? [],
      noReply: !!t.noReply,
      snoozedUntil: t.snoozedUntil ?? null,
      highlight: t.highlight ?? null,
    }));
  },
});

async function applyHidden(ctx: MutationCtx, userId: Id<"users">, match: Match[], hidden: boolean) {
  for (const t of await threadsFor(ctx, userId, match, 5000)) if (!!t.hiddenFromInbox !== hidden) await ctx.db.patch(t._id, { hiddenFromInbox: hidden || undefined });
}

/** Re-derives hiddenFromInbox for a set of matches from every sender inbox (one may still hide what another released). */
async function recomputeHidden(ctx: MutationCtx, userId: Id<"users">, touched: Match[]) {
  const all = await ctx.db.query("senderInboxes").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
  const hidden = new Set<string>();
  for (const s of all.filter((x) => !x.keepInInbox)) for (const t of await threadsFor(ctx, userId, s.match, 5000)) hidden.add(t._id);
  for (const t of await threadsFor(ctx, userId, touched, 5000)) {
    const hide = hidden.has(t._id);
    if (!!t.hiddenFromInbox !== hide) await ctx.db.patch(t._id, { hiddenFromInbox: hide || undefined });
  }
}

export const create = mutation({
  args: { sessionToken: v.string(), name: v.string(), match: matchV, keepInInbox: v.boolean(), includeReplies: v.boolean() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const match = normalize(a.match);
    const name = a.name.trim().slice(0, 60) || match[0].value;
    const all = await ctx.db.query("senderInboxes").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    if (all.length >= 50) fail("Fifty sender inboxes is the limit.");
    const id = await ctx.db.insert("senderInboxes", { userId, name, match, keepInInbox: a.keepInInbox, includeReplies: a.includeReplies, order: all.length + 1, createdAt: Date.now() });
    if (!a.keepInInbox) await applyHidden(ctx, userId, match, true); // retroactive
    return id;
  },
});

export const update = mutation({
  args: { sessionToken: v.string(), id: v.id("senderInboxes"), name: v.optional(v.string()), match: v.optional(matchV), keepInInbox: v.optional(v.boolean()), includeReplies: v.optional(v.boolean()) },
  handler: async (ctx, { sessionToken, id, ...patch }) => {
    const userId = await requireUser(ctx, sessionToken);
    const s = await ctx.db.get(id);
    if (!s || s.userId !== userId) fail("That inbox is gone.");
    const match = patch.match ? normalize(patch.match) : s.match;
    await ctx.db.patch(id, {
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 60) || s.name } : {}),
      match,
      ...(patch.keepInInbox !== undefined ? { keepInInbox: patch.keepInInbox } : {}),
      ...(patch.includeReplies !== undefined ? { includeReplies: patch.includeReplies } : {}),
    });
    await recomputeHidden(ctx, userId, [...s.match, ...match]);
  },
});

/** Deletes the view only; mail is never deleted. */
export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("senderInboxes") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const s = await ctx.db.get(a.id);
    if (!s || s.userId !== userId) return;
    await ctx.db.delete(s._id);
    await recomputeHidden(ctx, userId, s.match);
  },
});

export const reorder = mutation({
  args: { sessionToken: v.string(), ids: v.array(v.id("senderInboxes")) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    let i = 1;
    for (const id of a.ids) {
      const s = await ctx.db.get(id);
      if (s && s.userId === userId) await ctx.db.patch(id, { order: i++ });
    }
  },
});
