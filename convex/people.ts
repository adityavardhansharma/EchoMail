// Contacts (built from correspondence) and per-sender allow / block lists.
import { v } from "convex/values";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { kind as kindV } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { domainOf, type Addr } from "./lib/mail";
import { cleanName, pickName, type NameSource } from "./lib/contactName";

/**
 * Counts correspondence and learns names. Received mail is passed as [from], so its name is the one the person
 * sends with ("self"); sent mail passes the recipients, whose names someone typed ("others").
 */
export async function touchContacts(ctx: MutationCtx, userId: Id<"users">, people: Addr[], dir: "sent" | "received", at: number, mine: Set<string>) {
  const seen = new Set<string>();
  const source: NameSource = dir === "received" ? "self" : "others";
  for (const p of people) {
    const address = p.address.toLowerCase();
    if (mine.has(address) || seen.has(address)) continue;
    seen.add(address);
    const name = cleanName(p.name, address);
    const c = await ctx.db.query("contacts").withIndex("by_user", (q) => q.eq("userId", userId).eq("address", address)).unique();
    if (c) {
      const better = pickName({ name: c.name, source: c.nameSource }, { name, source });
      await ctx.db.patch(c._id, { [dir]: c[dir] + 1, lastAt: Math.max(c.lastAt, at), ...(better ? { name: better.name, nameSource: better.source } : {}) });
    } else
      await ctx.db.insert("contacts", { userId, address, name, nameSource: name ? source : undefined, sent: dir === "sent" ? 1 : 0, received: dir === "received" ? 1 : 0, lastAt: at, createdAt: at });
  }
}

/** Allow / block entries for an address and its domain, exact address first. */
export async function listEntries(ctx: QueryCtx, userId: Id<"users">, address: string): Promise<Doc<"senderLists">[]> {
  const out: Doc<"senderLists">[] = [];
  for (const sender of [address.toLowerCase(), `@${domainOf(address)}`]) {
    const e = await ctx.db.query("senderLists").withIndex("by_user", (q) => q.eq("userId", userId).eq("sender", sender)).unique();
    if (e) out.push(e);
  }
  return out;
}

export async function setListEntry(ctx: MutationCtx, userId: Id<"users">, sender: string, list: "allow" | "block", kind?: Doc<"senderLists">["kind"]) {
  const s = sender.trim().toLowerCase();
  const e = await ctx.db.query("senderLists").withIndex("by_user", (q) => q.eq("userId", userId).eq("sender", s)).unique();
  if (e) await ctx.db.patch(e._id, { list, at: Date.now(), ...(kind ? { kind } : {}) });
  else await ctx.db.insert("senderLists", { userId, sender: s, list, kind, at: Date.now() });
}

/** Ranked autocomplete: people you write to most, then recent. */
export const suggest = query({
  args: { sessionToken: v.string(), q: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    const q = a.q.trim().toLowerCase();
    if (!userId || !q) return [];
    const recent = await ctx.db.query("contacts").withIndex("by_user_last", (i) => i.eq("userId", userId)).order("desc").take(2000);
    const scored = recent
      .filter((c) => c.address.includes(q) || (c.name ?? "").toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || (c.name ?? "").toLowerCase().startsWith(q))
      .map((c) => ({ c, score: c.sent * 3 + c.received + (c.address.startsWith(q) ? 5 : 0) + Math.max(0, 5 - (Date.now() - c.lastAt) / (30 * 86_400_000)) }))
      .sort((x, y) => y.score - x.score)
      .slice(0, 8);
    return scored.map(({ c }) => ({ address: c.address, name: c.name ?? null, sent: c.sent, received: c.received }));
  },
});

/** Name a contact yourself; an empty name hands it back to what their mail says (learned again on the next message). */
export const rename = mutation({
  args: { sessionToken: v.string(), address: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const address = a.address.trim().toLowerCase();
    const name = cleanName(a.name, address);
    const c = await ctx.db.query("contacts").withIndex("by_user", (q) => q.eq("userId", userId).eq("address", address)).unique();
    if (!c) {
      if (!name) return;
      const now = Date.now();
      await ctx.db.insert("contacts", { userId, address, name, nameSource: "you", sent: 0, received: 0, lastAt: now, createdAt: now });
      return;
    }
    await ctx.db.patch(c._id, name ? { name, nameSource: "you" } : { name: undefined, nameSource: undefined });
  },
});

/** Everyone you've corresponded with, for the Contacts page. Search matches name and address. */
export const contacts = query({
  args: { sessionToken: v.string(), q: v.optional(v.string()), sort: v.optional(v.union(v.literal("recent"), v.literal("most"), v.literal("name"))) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const all = await ctx.db.query("contacts").withIndex("by_user_last", (i) => i.eq("userId", userId)).order("desc").take(5000);
    const q = (a.q ?? "").trim().toLowerCase();
    const hit = q ? all.filter((c) => c.address.includes(q) || (c.name ?? "").toLowerCase().includes(q)) : all;
    const sort = a.sort ?? "recent";
    if (sort === "most") hit.sort((x, y) => y.sent + y.received - (x.sent + x.received) || y.lastAt - x.lastAt);
    if (sort === "name") hit.sort((x, y) => (x.name ?? x.address).localeCompare(y.name ?? y.address, undefined, { sensitivity: "base" }));
    return {
      total: all.length,
      capped: all.length === 5000,
      rows: hit.slice(0, 500).map((c) => ({ address: c.address, name: c.name ?? null, nameSource: c.nameSource ?? null, sent: c.sent, received: c.received, lastAt: c.lastAt })),
    };
  },
});

/** One contact: their name, how you know them, latest mail from them, and whether they're allowed or blocked. */
export const contact = query({
  args: { sessionToken: v.string(), address: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const address = a.address.trim().toLowerCase();
    const c = await ctx.db.query("contacts").withIndex("by_user", (q) => q.eq("userId", userId).eq("address", address)).unique();
    if (!c) return null;
    const recent = await ctx.db.query("messages").withIndex("by_from", (q) => q.eq("userId", userId).eq("fromAddress", address)).order("desc").take(6);
    const entries = await listEntries(ctx, userId, address);
    return {
      address: c.address,
      name: c.name ?? null,
      nameSource: c.nameSource ?? null,
      sent: c.sent,
      received: c.received,
      lastAt: c.lastAt,
      since: c.createdAt,
      list: entries[0] ? { list: entries[0].list, sender: entries[0].sender } : null,
      recent: recent.map((m) => ({ id: m._id, threadId: m.threadId, subject: m.subject, snippet: m.snippet, date: m.date })),
    };
  },
});

/** Allow or block a sender from their contact page, or clear the entry. */
export const setSender = mutation({
  args: { sessionToken: v.string(), address: v.string(), list: v.union(v.literal("allow"), v.literal("block"), v.literal("none")) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const sender = a.address.trim().toLowerCase();
    if (a.list !== "none") return setListEntry(ctx, userId, sender, a.list);
    const e = await ctx.db.query("senderLists").withIndex("by_user", (q) => q.eq("userId", userId).eq("sender", sender)).unique();
    if (e) await ctx.db.delete(e._id);
  },
});

export const lists = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const all = await ctx.db.query("senderLists").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    return all.map((e) => ({ id: e._id, sender: e.sender, list: e.list, kind: e.kind ?? null, at: e.at }));
  },
});

export const removeListEntry = mutation({
  args: { sessionToken: v.string(), id: v.id("senderLists") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const e = await ctx.db.get(a.id);
    if (!e || e.userId !== userId) fail("That entry is gone.");
    await ctx.db.delete(e._id);
  },
});

export const imageAllowList = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    return (await ctx.db.query("imageAllow").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).map((x) => ({ id: x._id, sender: x.sender }));
  },
});

export const removeImageAllow = mutation({
  args: { sessionToken: v.string(), id: v.id("imageAllow") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const e = await ctx.db.get(a.id);
    if (e && e.userId === userId) await ctx.db.delete(e._id);
  },
});

export const kindArg = kindV;
