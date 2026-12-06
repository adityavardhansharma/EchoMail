// Messages are stored in three parts so the part that changes stays tiny:
//   messages       ~2 KB of headers and flags; patched on every read / star / move
//   messageBodies  text + html, written once, never patched (subscriptions on it never re-run)
//   searchDocs     the searchable text, with the few filter fields search needs
// Old rows still carry text / html / searchText inline until the backfill moves them; readers accept both.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type MessageFields = Omit<Doc<"messages">, "_id" | "_creationTime">;
export type NewMessage = MessageFields & { text?: string; html?: string; searchText: string };

export async function insertMessage(ctx: MutationCtx, m: NewMessage): Promise<Id<"messages">> {
  const { text, html, searchText, ...slim } = m;
  const id = await ctx.db.insert("messages", slim);
  if (text !== undefined || html !== undefined) await ctx.db.insert("messageBodies", { userId: m.userId, messageId: id, text, html });
  await ctx.db.insert("searchDocs", {
    userId: m.userId,
    messageId: id,
    threadId: m.threadId,
    date: m.date,
    folder: m.folder,
    addressId: m.addressId,
    hasAttachments: m.hasAttachments,
    searchText,
  });
  return id;
}

export type Body = { text: string | null; html: string | null };

/** The inline body (big HTML lives in storage: see messages.bodyBlob). */
export async function bodyOf(ctx: QueryCtx, m: Doc<"messages">): Promise<Body> {
  if (m.text !== undefined || m.html !== undefined) return { text: m.text ?? null, html: m.html ?? null };
  const b = await ctx.db.query("messageBodies").withIndex("by_message", (q) => q.eq("messageId", m._id)).unique();
  return { text: b?.text ?? null, html: b?.html ?? null };
}

/** Searchable text for in-memory matching (agent tools, rule tests). */
export async function searchTextOf(ctx: QueryCtx, m: Doc<"messages">): Promise<string> {
  if (m.searchText !== undefined) return m.searchText;
  const s = await ctx.db.query("searchDocs").withIndex("by_message", (q) => q.eq("messageId", m._id)).unique();
  return s?.searchText ?? `${m.subject} ${m.snippet}`;
}

/**
 * Moves one legacy message's inline body and search text into their own tables. Idempotent.
 * Returns false when there was nothing to move.
 */
export async function splitLegacyMessage(ctx: MutationCtx, m: Doc<"messages">): Promise<boolean> {
  const hasInline = m.text !== undefined || m.html !== undefined || m.searchText !== undefined;
  if (!hasInline) return false;
  if (m.text !== undefined || m.html !== undefined) {
    const existing = await ctx.db.query("messageBodies").withIndex("by_message", (q) => q.eq("messageId", m._id)).unique();
    if (!existing) await ctx.db.insert("messageBodies", { userId: m.userId, messageId: m._id, text: m.text, html: m.html });
  }
  const s = await ctx.db.query("searchDocs").withIndex("by_message", (q) => q.eq("messageId", m._id)).unique();
  if (!s)
    await ctx.db.insert("searchDocs", {
      userId: m.userId,
      messageId: m._id,
      threadId: m.threadId,
      date: m.date,
      folder: m.folder,
      addressId: m.addressId,
      hasAttachments: m.hasAttachments,
      searchText: m.searchText ?? `${m.subject} ${m.text ?? ""}`.slice(0, 16_000),
    });
  await ctx.db.patch(m._id, { text: undefined, html: undefined, searchText: undefined });
  return true;
}

type SearchFilter = { userId: Id<"users">; text: string; folder?: Doc<"messages">["folder"]; addressId?: Id<"addresses">; hasAttachments?: boolean };

/** Full-text hits, best first: the new search rows, plus not-yet-migrated legacy rows. */
export async function searchMessages(ctx: QueryCtx, f: SearchFilter, take: number): Promise<Doc<"messages">[]> {
  const rows = await ctx.db
    .query("searchDocs")
    .withSearchIndex("search", (s) => {
      let x = s.search("searchText", f.text).eq("userId", f.userId);
      if (f.folder) x = x.eq("folder", f.folder);
      if (f.addressId) x = x.eq("addressId", f.addressId);
      if (f.hasAttachments) x = x.eq("hasAttachments", true);
      return x;
    })
    .take(take);
  const legacy = await legacySearch(ctx, f, take);
  const out: Doc<"messages">[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.max(rows.length, legacy.length) && out.length < take; i++) {
    const r = rows[i];
    if (r && !seen.has(r.messageId)) {
      seen.add(r.messageId);
      const m = await ctx.db.get(r.messageId);
      if (m) out.push(m);
    }
    const l = legacy[i];
    if (l && !seen.has(l._id)) {
      seen.add(l._id);
      out.push(l);
    }
  }
  return out;
}

export async function legacySearch(ctx: QueryCtx, f: SearchFilter, take: number): Promise<Doc<"messages">[]> {
  return ctx.db
    .query("messages")
    .withSearchIndex("search", (s) => {
      let x = s.search("searchText", f.text).eq("userId", f.userId);
      if (f.folder) x = x.eq("folder", f.folder);
      if (f.addressId) x = x.eq("addressId", f.addressId);
      if (f.hasAttachments) x = x.eq("hasAttachments", true);
      return x;
    })
    .take(take);
}

/** A page of full-text hits as messages. The first page also folds in not-yet-migrated legacy rows. */
export async function searchPage(ctx: QueryCtx, f: SearchFilter, opts: { numItems: number; cursor: string | null }) {
  const res = await ctx.db
    .query("searchDocs")
    .withSearchIndex("search", (s) => {
      let x = s.search("searchText", f.text).eq("userId", f.userId);
      if (f.folder) x = x.eq("folder", f.folder);
      if (f.hasAttachments) x = x.eq("hasAttachments", true);
      return x;
    })
    .paginate(opts);
  const page: Doc<"messages">[] = [];
  const seen = new Set<string>();
  for (const r of res.page) {
    const m = await ctx.db.get(r.messageId);
    if (m && !seen.has(m._id)) {
      seen.add(m._id);
      page.push(m);
    }
  }
  if (!opts.cursor) for (const m of await legacySearch(ctx, f, opts.numItems)) if (!seen.has(m._id)) (seen.add(m._id), page.push(m));
  return { page, isDone: res.isDone, continueCursor: res.continueCursor };
}
