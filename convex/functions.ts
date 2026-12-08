// Every mutation in this backend is built from here, so these triggers see every write:
// - sidebar counts (userCounters) follow thread and draft changes instead of being recounted by a scan;
// - a message's search row follows its folder / thread / inbox, and its body and search rows go when it goes.
// Writes that don't change a count write nothing (a draft autosave doesn't touch the counters).
import { customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { Triggers } from "convex-helpers/server/triggers";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { syncRow } from "./lib/threadRow";
import { internalMutation as rawInternalMutation, mutation as rawMutation, type MutationCtx } from "./_generated/server";

const triggers = new Triggers<DataModel>();

export type Counters = Omit<Doc<"userCounters">, "_id" | "_creationTime" | "userId" | "building" | "aliasesOn">;

export function emptyCounters(): Counters {
  return { inboxUnread: 0, inboxVisible: 0, byAddress: {}, byKind: {}, later: 0, aside: 0, snoozed: 0, screener: 0, spam: 0, labels: [], drafts: 0, scheduled: 0 };
}

/** What one thread adds to its owner's counts. */
export function threadContribution(t: Doc<"threads">, c: Counters, sign: 1 | -1): void {
  if (t.folder === "inbox" && !t.hiddenFromInbox) {
    c.inboxVisible += sign;
    if (t.unread) {
      c.inboxUnread += sign;
      if (t.addressId) c.byAddress[t.addressId] = (c.byAddress[t.addressId] ?? 0) + sign;
      c.byKind[t.kind] = (c.byKind[t.kind] ?? 0) + sign;
    }
  }
  if (t.folder === "inbox") {
    for (const l of new Set(t.labels ?? [])) {
      const hit = c.labels.find((x) => x.label === l);
      if (hit) hit.n += sign;
      else c.labels.push({ label: l, n: sign });
    }
  }
  if (t.folder === "later" || t.folder === "aside" || t.folder === "snoozed" || t.folder === "screener" || t.folder === "spam") c[t.folder] += sign;
}

export function draftContribution(d: Doc<"drafts">, c: Counters, sign: 1 | -1): void {
  if (d.sendAt) c.scheduled += sign;
  else c.drafts += sign;
}

/** Drops zero entries so the doc stays small and equal-valued docs compare equal. */
export function tidy(c: Counters): Counters {
  const byAddress = Object.fromEntries(Object.entries(c.byAddress).filter(([, n]) => n !== 0));
  const byKind = Object.fromEntries(Object.entries(c.byKind).filter(([, n]) => n !== 0));
  const labels = c.labels.filter((l) => l.n !== 0).sort((a, b) => a.label.localeCompare(b.label));
  return { ...c, byAddress, byKind, labels };
}

const same = (a: Counters, b: Counters) => JSON.stringify(tidy(a)) === JSON.stringify(tidy(b));

/**
 * Applies a change to a user's counters. When the user has no counters doc yet (not backfilled), nothing is
 * written: counts.ts falls back to scanning until the backfill creates it from a full recount.
 */
async function applyDelta(
  ctx: { innerDb: MutationCtx["db"] },
  userId: Id<"users">,
  row: { table: "threads" | "drafts"; createdAt: number },
  edit: (c: Counters) => void,
) {
  const doc = await ctx.innerDb.query("userCounters").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  if (!doc) return;
  if (doc.building) {
    // A recount is scanning rows oldest first. Rows it has passed, and rows made after it started, are ours to
    // keep current; rows still ahead of it will be counted as they are when it gets there.
    const job = await ctx.innerDb.query("migrationState").withIndex("by_name", (q) => q.eq("name", "counters")).unique();
    if (job) {
      const upTo = row.table === "threads" ? job.threadsUpTo : job.draftsUpTo;
      if (row.createdAt < job.start && row.createdAt > upTo) return;
    }
  }
  const { _id, _creationTime, userId: _u, building: _b, aliasesOn: _a, ...cur } = doc;
  const next: Counters = { ...cur, byAddress: { ...cur.byAddress }, byKind: { ...cur.byKind }, labels: cur.labels.map((l) => ({ ...l })) };
  edit(next);
  if (same(cur, next)) return;
  await ctx.innerDb.patch(_id, tidy(next));
}

/** Counted in a sender inbox's unread number. */
const inboxUnread = (t: Doc<"threads"> | null) => !!t && t.unread && t.folder === "inbox";

triggers.register("threads", async (ctx, change) => {
  const d = change.newDoc ?? change.oldDoc;
  // Sender inboxes this thread belongs to: keep their unread numbers current, and forget a deleted thread.
  const was = inboxUnread(change.oldDoc);
  const now = inboxUnread(change.newDoc);
  if (was !== now || !change.newDoc) {
    const members = await ctx.innerDb.query("senderInboxThreads").withIndex("by_thread", (q) => q.eq("threadId", change.id)).collect();
    for (const m of members) {
      if (was !== now) {
        const s = await ctx.innerDb.get(m.inboxId);
        if (s && s.unread !== undefined) await ctx.innerDb.patch(s._id, { unread: Math.max(0, s.unread + (now ? 1 : -1)) });
      }
      if (!change.newDoc) await ctx.innerDb.delete(m._id);
    }
  }
  await applyDelta(ctx, d.userId, { table: "threads", createdAt: d._creationTime }, (c) => {
    if (change.oldDoc) threadContribution(change.oldDoc, c, -1);
    if (change.newDoc) threadContribution(change.newDoc, c, 1);
  });
});

triggers.register("drafts", async (ctx, change) => {
  const before = change.oldDoc ? !!change.oldDoc.sendAt : null;
  const after = change.newDoc ? !!change.newDoc.sendAt : null;
  if (before === after) return; // autosave and other edits: no count changes, no write
  const d = change.newDoc ?? change.oldDoc;
  await applyDelta(ctx, d.userId, { table: "drafts", createdAt: d._creationTime }, (c) => {
    if (change.oldDoc) draftContribution(change.oldDoc, c, -1);
    if (change.newDoc) draftContribution(change.newDoc, c, 1);
  });
});

triggers.register("messages", async (ctx, change) => {
  if (change.operation === "delete") {
    for (const table of ["messageBodies", "searchDocs"] as const) {
      const rows = await ctx.innerDb.query(table).withIndex("by_message", (q) => q.eq("messageId", change.id)).collect();
      for (const r of rows) await ctx.innerDb.delete(r._id);
    }
    return;
  }
  if (change.operation !== "update") return;
  const a = change.oldDoc;
  const b = change.newDoc;
  if (a.folder === b.folder && a.threadId === b.threadId && a.addressId === b.addressId && a.hasAttachments === b.hasAttachments) return;
  const s = await ctx.innerDb.query("searchDocs").withIndex("by_message", (q) => q.eq("messageId", change.id)).unique();
  if (s) await ctx.innerDb.patch(s._id, { folder: b.folder, threadId: b.threadId, addressId: b.addressId, hasAttachments: b.hasAttachments });
});

// Active alias count on userCounters: only writes when an alias turns on/off or is added/removed (not on every email).
triggers.register("aliases", async (ctx, change) => {
  const wasOn = change.oldDoc?.status === "on";
  const nowOn = change.newDoc?.status === "on";
  if (wasOn === nowOn) return;
  const userId = (change.newDoc ?? change.oldDoc).userId;
  const doc = await ctx.innerDb.query("userCounters").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  if (!doc || doc.aliasesOn === undefined) return;
  await ctx.innerDb.patch(doc._id, { aliasesOn: Math.max(0, doc.aliasesOn + (nowOn ? 1 : -1)) });
});

// Per-status contact counts on lists: only writes when a contact is added/removed or changes status (not on opens/clicks).
triggers.register("listContacts", async (ctx, change) => {
  const oldSt = change.oldDoc?.status;
  const newSt = change.newDoc?.status;
  if (oldSt === newSt) return;
  const listId = (change.newDoc ?? change.oldDoc).listId;
  const list = await ctx.innerDb.get(listId);
  if (!list?.counts) return;
  const next = { ...list.counts };
  if (oldSt) next[oldSt] = Math.max(0, next[oldSt] - 1);
  if (newSt) next[newSt] = next[newSt] + 1;
  await ctx.innerDb.patch(list._id, { counts: next });
});

// Delta sync: append each change to a thread's list row to the user's change log (convex/sync.ts reads it).
triggers.register("threads", async (ctx, change) => {
  const before = change.oldDoc ? JSON.stringify(syncRow(change.oldDoc)) : null;
  const after = change.newDoc ? syncRow(change.newDoc) : null;
  if (after && before === JSON.stringify(after)) return; // a field the list doesn't show
  const userId = (change.newDoc ?? change.oldDoc).userId;
  const head = await ctx.innerDb.query("syncHeads").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  const seq = (head?.seq ?? 0) + 1;
  if (head) await ctx.innerDb.patch(head._id, { seq });
  else await ctx.innerDb.insert("syncHeads", { userId, seq, floor: 1 });
  await ctx.innerDb.insert("syncLog", { userId, seq, threadId: change.id, row: after, at: Date.now() });
});

export const mutation = customMutation(rawMutation, customCtx(triggers.wrapDB));
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));
