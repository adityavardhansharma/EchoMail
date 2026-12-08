// Cleanup: every sender ranked by how much they send and how much of it you read, with one-key fixes.
// All of it is computed here from mail already stored; nothing about your senders leaves Convex.
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { maybeUser, requireUser } from "./lib/auth";
import { domainOf } from "./lib/mail";
import { setThreadFields } from "./mail";
import { countDone } from "./settings";
import { setListEntry } from "./people";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** How long a sender gets to stop after an unsubscribe before we call it out. */
export const UNSUB_GRACE_MS = 3 * DAY;
const SCAN = 4000;

export type UnsubHow = "one-click" | "email" | "page";

export type SenderStat = {
  address: string;
  name: string | null;
  kind: Doc<"threads">["kind"];
  count: number;
  read: number;
  inInbox: number;
  lastAt: number;
  weeks: number[]; // oldest → newest, one bucket per week
  list: boolean; // a mailing list or bulk sender
  unsubscribe: { messageId: Id<"messages">; how: UnsubHow } | null;
  unsubscribedAt: number | null;
  /** Mail that arrived after the grace period following an unsubscribe. */
  ignoredUnsubscribe: number;
  status: "allow" | "block" | null;
};

/** How a List-Unsubscribe header would be honoured, from best to worst. */
export function unsubscribeHow(u: Doc<"messages">["unsubscribe"]): UnsubHow | null {
  if (!u) return null;
  if (u.oneClick && u.http) return "one-click";
  if (u.mailto) return "email";
  if (u.http) return "page";
  return null;
}

/** Pure aggregation, separate from the database so it can be unit tested. */
export function aggregate(
  msgs: Pick<Doc<"messages">, "_id" | "from" | "fromAddress" | "date" | "unread" | "folder" | "threadId" | "listId" | "unsubscribe" | "unsubscribedAt">[],
  now: number,
  weeks: number,
) {
  const by = new Map<string, Omit<SenderStat, "kind" | "status"> & { latestThread: Id<"threads">; inboxThreads: Set<string> }>();
  const since = now - weeks * WEEK;
  // Newest first, so the first header seen per sender is the one they currently honour.
  const sorted = [...msgs].sort((x, y) => y.date - x.date);
  for (const m of sorted) {
    const address = (m.fromAddress ?? m.from.address).toLowerCase();
    let s = by.get(address);
    if (!s) {
      s = {
        address,
        name: m.from.name ?? null,
        count: 0,
        read: 0,
        inInbox: 0,
        lastAt: m.date,
        weeks: new Array(weeks).fill(0),
        list: false,
        unsubscribe: null,
        unsubscribedAt: null,
        ignoredUnsubscribe: 0,
        latestThread: m.threadId,
        inboxThreads: new Set(),
      };
      by.set(address, s);
    }
    s.count++;
    if (!m.unread) s.read++;
    if (m.folder === "inbox") s.inboxThreads.add(m.threadId);
    if (m.date > s.lastAt) {
      s.lastAt = m.date;
      s.latestThread = m.threadId;
      if (m.from.name) s.name = m.from.name;
    }
    const w = Math.floor((m.date - since) / WEEK);
    if (w >= 0 && w < weeks) s.weeks[w]++;
    if (m.listId || m.unsubscribe) s.list = true;
    if (m.unsubscribedAt) s.unsubscribedAt = Math.max(s.unsubscribedAt ?? 0, m.unsubscribedAt);
    const how = unsubscribeHow(m.unsubscribe);
    if (how && !s.unsubscribe) s.unsubscribe = { messageId: m._id, how };
  }
  for (const m of sorted) {
    const s = by.get((m.fromAddress ?? m.from.address).toLowerCase())!;
    if (s.unsubscribedAt && m.date > s.unsubscribedAt + UNSUB_GRACE_MS) s.ignoredUnsubscribe++;
  }
  for (const s of by.values()) {
    s.inInbox = s.inboxThreads.size;
    // Unsubscribed and they stopped: nothing left to do. Unsubscribed and they didn't: offer it again (and Block).
    if (s.unsubscribedAt && !s.ignoredUnsubscribe) s.unsubscribe = null;
  }
  return [...by.values()];
}

async function myLists(ctx: QueryCtx, userId: Id<"users">) {
  const entries = await ctx.db.query("senderLists").withIndex("by_user", (i) => i.eq("userId", userId)).take(5000);
  return new Map(entries.map((e) => [e.sender, e.list] as const));
}

/** Senders of the last `weeks` weeks (default 13), most mail first. */
export const overview = query({
  args: { sessionToken: v.string(), weeks: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const weeks = Math.max(1, Math.min(26, Math.round(a.weeks ?? 13)));
    const now = Date.now();
    const msgs = (
      await ctx.db
        .query("messages")
        .withIndex("by_user_date", (i) => i.eq("userId", userId).gte("date", now - weeks * WEEK))
        .order("desc")
        .take(SCAN)
    ).filter((m) => m.direction === "in" && m.folder !== "spam");
    const lists = await myLists(ctx, userId);
    const stats = aggregate(msgs, now, weeks)
      .sort((x, y) => y.count - x.count || y.lastAt - x.lastAt)
      .slice(0, 400);
    const latestThreads = await Promise.all(stats.map((s) => ctx.db.get(s.latestThread)));
    const senders: SenderStat[] = stats.map((s, idx) => {
      const t = latestThreads[idx];
      const { latestThread: _t, inboxThreads: _i, ...rest } = s;
      return { ...rest, kind: t?.kind ?? (s.list ? "newsletter" : "person"), status: lists.get(s.address) ?? lists.get(`@${domainOf(s.address)}`) ?? null };
    });
    return { senders, weeks, scanned: msgs.length, capped: msgs.length >= SCAN };
  },
});

/** One sender's recent mail, for the detail pane and bundles. */
export const sender = query({
  args: { sessionToken: v.string(), address: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const address = a.address.trim().toLowerCase();
    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_from", (i) => i.eq("userId", userId).eq("fromAddress", address))
      .order("desc")
      .take(200);
    const now = Date.now();
    const inbound = msgs.filter((m) => m.direction === "in");
    const [stat] = aggregate(inbound, now, 13);
    const window = inbound.filter((m) => m.date >= now - 13 * WEEK);
    if (!stat) return { address, name: null, count: 0, read: 0, recent: [], threadIds: [] as Id<"threads">[], unsubscribe: null, unsubscribedAt: null, ignoredUnsubscribe: 0 };
    const seen = new Set<string>();
    const recent = [];
    for (const m of msgs) {
      if (seen.has(m.threadId)) continue;
      seen.add(m.threadId);
      if (recent.length < 8) recent.push({ threadId: m.threadId, subject: m.subject || "(no subject)", date: m.date, unread: m.unread, folder: m.folder });
    }
    return {
      address,
      name: stat.name,
      count: window.length,
      read: window.filter((m) => !m.unread).length,
      recent,
      threadIds: [...seen] as Id<"threads">[],
      unsubscribe: stat.unsubscribe,
      unsubscribedAt: stat.unsubscribedAt,
      ignoredUnsubscribe: stat.ignoredUnsubscribe,
    };
  },
});

async function senderThreads(ctx: QueryCtx, userId: Id<"users">, address: string, folders: Set<string>) {
  const msgs = await ctx.db
    .query("messages")
    .withIndex("by_from", (i) => i.eq("userId", userId).eq("fromAddress", address))
    .order("desc")
    .take(1000);
  const out: Doc<"threads">[] = [];
  const seen = new Set<string>();
  for (const m of msgs) {
    if (seen.has(m.threadId)) continue;
    seen.add(m.threadId);
    const t = await ctx.db.get(m.threadId);
    if (t && t.userId === userId && folders.has(t.folder)) out.push(t);
  }
  return out;
}

/** Marks every inbox thread from a sender done. Returns the threads so the app can undo. */
export const clear = mutation({
  args: { sessionToken: v.string(), address: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const threads = await senderThreads(ctx, userId, a.address.trim().toLowerCase(), new Set(["inbox"]));
    for (const t of threads) await setThreadFields(ctx, t, { folder: "archive" });
    await countDone(ctx, userId, threads.length);
    return threads.map((t) => t._id);
  },
});

/** Blocks a sender: future mail goes to Spam, and what's still waiting moves there too. */
export const block = mutation({
  args: { sessionToken: v.string(), address: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const address = a.address.trim().toLowerCase();
    await setListEntry(ctx, userId, address, "block");
    const threads = await senderThreads(ctx, userId, address, new Set(["inbox", "later", "aside", "snoozed", "screener"]));
    for (const t of threads) await setThreadFields(ctx, t, { folder: "spam" });
    return threads.map((t) => ({ id: t._id, folder: t.folder }));
  },
});

/** Undo for block: takes the sender off the block list and puts their threads back where they were. */
export const unblock = mutation({
  args: { sessionToken: v.string(), address: v.string(), restore: v.array(v.object({ id: v.id("threads"), folder: v.string() })) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const address = a.address.trim().toLowerCase();
    const e = await ctx.db.query("senderLists").withIndex("by_user", (i) => i.eq("userId", userId).eq("sender", address)).unique();
    if (e?.list === "block") await ctx.db.delete(e._id);
    for (const r of a.restore.slice(0, 1000)) {
      const t = await ctx.db.get(r.id);
      const folder = r.folder as Doc<"threads">["folder"];
      if (t && t.userId === userId && t.folder === "spam") await setThreadFields(ctx, t, { folder });
    }
  },
});
