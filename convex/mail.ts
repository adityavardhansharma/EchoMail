// Mail data: the inbox list, threads, triage and search. Everything here is local to Convex:
// no Resend calls, so the UI stays instant and Resend's rate limit is untouched.
import { paginationOptsValidator } from "convex/server";
import { v, type ObjectType } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { bodyOf, insertMessage, searchMessages } from "./lib/messages";
import { row, syncRow, type ThreadRow } from "./lib/threadRow";
import { threadAccess } from "./lib/team";
import { folder as folderV, inboundMessage, kind as kindV } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { domainOf, participantsKey, type Addr } from "./lib/mail";
import { SPAM_THRESHOLD } from "./lib/inboundSignals";
import { ruleMatches } from "./lib/rules";
import { countDone, settingsFor } from "./settings";
import { listEntries, setListEntry, touchContacts } from "./people";
import { matchesSender, noteInbound } from "./senderInboxes";
import { matchesOperators, parseSearch } from "./lib/searchQuery";
import { deleteBlobInMutation } from "./lib/storage";
import { edgeConfig, signEdgeGet } from "./lib/edgeBlob";

export type Box = "inbox" | "later" | "aside" | "snoozed" | "screener" | "spam" | "archive" | "trash" | "starred" | "sent";
const box = v.union(
  v.literal("inbox"),
  v.literal("later"),
  v.literal("aside"),
  v.literal("snoozed"),
  v.literal("screener"),
  v.literal("spam"),
  v.literal("archive"),
  v.literal("trash"),
  v.literal("starred"),
  v.literal("sent"),
);
/** Triage places that count as "still to deal with"; moving out of them to Done counts toward inbox zero. */
const ACTIVE = new Set(["inbox", "later", "aside", "snoozed"]);

const DAY = 86_400_000;
export const SUBJECT_FALLBACK_MS = 7 * DAY;
/** A subject-only match never grows a thread past this many messages or this age. */
export const SUBJECT_FALLBACK_MAX = 50;
export const SUBJECT_FALLBACK_SPAN_MS = 30 * DAY;
export const TRASH_DAYS = 30;

export { row, type ThreadRow };


function emptyPage() {
  return { page: [] as ThreadRow[], isDone: true, continueCursor: "" };
}

export const listThreads = query({
  args: {
    sessionToken: v.string(),
    box,
    addressId: v.optional(v.id("addresses")),
    kinds: v.optional(v.array(kindV)), // category tabs / streams
    label: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
    // Rows shaped for the client's thread store (syncRow) instead of the list row. Optional: older apps omit it.
    full: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const shape = a.full ? syncRow : row;
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return emptyPage();
    let q;
    const oneKind = a.kinds?.length === 1 && !a.addressId && a.box !== "starred" && a.box !== "sent" ? a.kinds[0] : null;
    if (oneKind) {
      const f = a.box as Doc<"threads">["folder"];
      q = ctx.db.query("threads").withIndex("by_folder_kind", (i) => i.eq("userId", userId).eq("folder", f).eq("kind", oneKind));
    } else if (a.box === "starred") {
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
    if (a.box === "inbox") ordered = ordered.filter((x) => x.neq(x.field("hiddenFromInbox"), true));
    if (a.kinds && !oneKind) {
      const ks = a.kinds;
      ordered = ordered.filter((x) => x.or(...ks.map((k) => x.eq(x.field("kind"), k))));
    }
    if (a.label) {
      // Labels are few per thread; filter after the page is read.
      const res = await ordered.paginate(a.paginationOpts);
      const want = a.label.toLowerCase();
      return { ...res, page: res.page.filter((t) => (t.labels ?? []).some((l) => l.toLowerCase() === want)).map(shape) };
    }
    const res = await ordered.paginate(a.paginationOpts);
    return { ...res, page: res.page.map(shape) };
  },
});

/** Unread counts for the sidebar: All Inboxes plus each address; drafts count. */
export const counts = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return null;
    // Kept up to date by triggers (convex/functions.ts): one small doc instead of thousands of threads.
    const c = await ctx.db.query("userCounters").withIndex("by_user", (i) => i.eq("userId", userId)).unique();
    if (c && !c.building) {
      return {
        inbox: c.inboxUnread,
        byAddress: c.byAddress,
        byKind: { person: 0, newsletter: 0, record: 0, update: 0, ...c.byKind },
        drafts: c.drafts,
        scheduled: c.scheduled,
        later: c.later,
        aside: c.aside,
        snoozed: c.snoozed,
        screener: c.screener,
        spam: c.spam,
        labels: c.labels.map((l) => l.label),
        inboxEmpty: c.inboxVisible <= 0,
      };
    }
    // Not backfilled yet (see migrations.ts): count the slow way.
    const unread = await ctx.db
      .query("threads")
      .withIndex("by_unread", (i) => i.eq("userId", userId).eq("folder", "inbox").eq("unread", true))
      .take(5000);
    const visible = unread.filter((t) => !t.hiddenFromInbox);
    const byAddress: Record<string, number> = {};
    const byKind: Record<string, number> = { person: 0, newsletter: 0, record: 0, update: 0 };
    for (const t of visible) {
      if (t.addressId) byAddress[t.addressId] = (byAddress[t.addressId] ?? 0) + 1;
      byKind[t.kind] = (byKind[t.kind] ?? 0) + 1;
    }
    const drafts = await ctx.db.query("drafts").withIndex("by_user", (i) => i.eq("userId", userId)).take(1000);
    const count = async (f: Doc<"threads">["folder"]) =>
      (await ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", userId).eq("folder", f)).take(999)).length;
    const inboxAny = await ctx.db
      .query("threads")
      .withIndex("by_folder", (i) => i.eq("userId", userId).eq("folder", "inbox"))
      .filter((x) => x.neq(x.field("hiddenFromInbox"), true))
      .first();
    const labels = new Set<string>();
    for (const t of await ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", userId).eq("folder", "inbox")).take(500)) for (const l of t.labels ?? []) labels.add(l);
    return {
      inbox: visible.length,
      byAddress,
      byKind,
      drafts: drafts.filter((d) => !d.sendAt).length,
      scheduled: drafts.filter((d) => !!d.sendAt).length,
      later: await count("later"),
      aside: await count("aside"),
      snoozed: await count("snoozed"),
      screener: await count("screener"),
      spam: await count("spam"),
      labels: [...labels].sort(),
      inboxEmpty: !inboxAny,
    };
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
    return threadPayload(ctx, t);
  },
});

const SMALL_INLINE_BODY_MAX = 8_192;

/** A thread with its messages and files, for the reading pane. Shared inboxes reuse it for members. */
export async function threadPayload(ctx: QueryCtx, t: Doc<"threads">, opts: { bodies?: boolean; inlineSmallBodies?: boolean } = {}) {
  const withBodies = opts.bodies !== false;
  const inlineSmall = !withBodies && opts.inlineSmallBodies === true;
  const userId = t.userId;
  const edge = edgeConfig();
  {
    const [all, al, mergeHit] = await Promise.all([
      ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect(),
      t.aliasId ? ctx.db.get(t.aliasId) : Promise.resolve(null),
      t.hasMerges !== undefined
        ? Promise.resolve(t.hasMerges)
        : ctx.db.query("threadMerges").withIndex("by_into", (i) => i.eq("intoId", t._id)).first().then(Boolean),
    ]);
    // Reactions aren't shown as mail: they hang off the message they react to.
    const msgs = all.filter((m) => !m.reaction);
    const reactionsOf = new Map<string, { emoji: string; from: typeof all[number]["from"]; date: number }[]>();
    for (const r of all) if (r.reaction) reactionsOf.set(r.reaction.targetId, [...(reactionsOf.get(r.reaction.targetId) ?? []), { emoji: r.reaction.emoji, from: r.from, date: r.date }]);
    // Only this thread's senders and their domains: reading the whole allow-list made every thread payload
    // (a live query) re-run whenever any sender anywhere was allowed, and grew with the list.
    const candidates = new Set<string>();
    for (const m of msgs) if (m.direction !== "out") candidates.add(m.from.address).add(`@${domainOf(m.from.address)}`);
    const allowed = new Set<string>();
    await Promise.all(
      [...candidates].map(async (sender) => {
        const hit = await ctx.db.query("imageAllow").withIndex("by_user", (i) => i.eq("userId", userId).eq("sender", sender)).first();
        if (hit) allowed.add(sender);
      }),
    );
    // Deduplicate sentBy user lookups across messages in the same thread.
    const sentByIds = [...new Set(msgs.map((m) => m.sentBy).filter((x): x is Id<"users"> => !!x))];
    const sentByUsers = new Map<string, string | null>(
      await Promise.all(sentByIds.map(async (id) => [id, (await ctx.db.get(id))?.username ?? null] as const)),
    );
    // For inlineSmallBodies, only inline the messages that open by default (last + first unread) when tiny,
    // so short personal replies open with 0 extra round-trips while keeping threadMeta small on long threads.
    const autoOpenIds = new Set<string>();
    if (inlineSmall && msgs.length) {
      autoOpenIds.add(msgs[msgs.length - 1]._id);
      const firstUnread = msgs.find((m) => m.unread);
      if (firstUnread) autoOpenIds.add(firstUnread._id);
    }
    const messages = await Promise.all(
      msgs.map(async (m) => {
        const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
        let body: { text: string | null; html: string | null } = { text: null, html: null };
        let bodyIncluded = withBodies;
        if (withBodies) {
          body = await bodyOf(ctx, m);
        } else if (inlineSmall && !m.bodyBlob && autoOpenIds.has(m._id)) {
          const b = await bodyOf(ctx, m);
          const totalLen = (b.text?.length ?? 0) + (b.html?.length ?? 0);
          if (totalLen <= SMALL_INLINE_BODY_MAX) {
            body = b;
            bodyIncluded = true;
          }
        }
        const bodyUrl =
          edge && m.bodyBlob?.kind === "r2" ? await signEdgeGet(m.bodyBlob.key, {}, edge) : null;
        const attachments = await Promise.all(
          atts.map(async (x) => {
            const url = edge && x.status === "stored" && x.blob?.kind === "r2"
              ? await signEdgeGet(x.blob.key, { filename: x.filename, download: false }, edge)
              : null;
            const downloadUrl = edge && !x.inline && x.status === "stored" && x.blob?.kind === "r2"
              ? await signEdgeGet(x.blob.key, { filename: x.filename, download: true }, edge)
              : null;
            return {
              id: x._id,
              filename: x.filename,
              contentType: x.contentType,
              size: x.size,
              inline: x.inline,
              contentId: x.contentId ?? null,
              status: x.status,
              url,
              downloadUrl,
            };
          }),
        );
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
          text: body.text,
          html: body.html,
          bodyInStorage: !!m.bodyBlob,
          bodyUrl,
          /** False when this payload was built without bodies: fetch them with mail.body (they never change). */
          bodyIncluded,
          auth: m.auth ?? null,
          unread: m.unread,
          unsubscribe: m.unsubscribe ?? null,
          unsubscribedAt: m.unsubscribedAt ?? null,
          invite: m.invite ?? null,
          spam: m.spam ?? null,
          sentBy: m.sentBy ? (sentByUsers.get(m.sentBy) ?? null) : null,
          listId: m.listId ?? null,
          delivery: m.direction === "out" ? (m.delivery ?? null) : null,
          reactions: reactionsOf.get(m._id) ?? [],
          highlight: m.highlight ?? null,
          imagesAllowed: allowed.has(m.from.address) || allowed.has(`@${domainOf(m.from.address)}`) || m.direction === "out",
          attachments,
        };
      }),
    );
    const alias = al && al.status !== "deleted" ? { id: al._id, address: al.address, label: al.label, on: al.status === "on", leak: al.leak ?? null } : null;
    return { ...row(t), hasMerges: mergeHit, messages, alias };
  }
}

/**
 * The reading pane without heavy bodies: a few KB per message, so marking read, starring or a delivery update
 * re-sends little. Tiny replies (<= 8 KB) open with 0 extra hops; rich HTML bodies come directly from Cloudflare
 * Edge / R2 (bodyUrl) or one-shot `body`.
 */
export const threadMeta = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const t = await ownedThread(ctx, userId, a.threadId);
    if (!t) return null;
    return threadPayload(ctx, t, { bodies: false, inlineSmallBodies: true });
  },
});

/** Enough for the threads on a phone's screen, few enough to stay well inside a query's read limits. */
const META_MANY_MAX = 8;

/**
 * threadMeta for several threads at once, for prefetching a list: one trip instead of one per thread. Threads that
 * are gone or aren't yours are left out. One-shot use: subscribing to it would re-send all of them on any change.
 */
export const threadMetaMany = query({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const ids = [...new Set(a.threadIds)].slice(0, META_MANY_MAX);
    const all = await Promise.all(
      ids.map(async (id) => {
        const t = await ownedThread(ctx, userId, id);
        return t ? threadPayload(ctx, t, { bodies: false, inlineSmallBodies: true }) : null;
      }),
    );
    return all.filter((x) => x !== null);
  },
});

/** One message's inline body. Never changes once written; big HTML is in storage (fetch via files.blobUrls). */
export const body = query({
  args: { sessionToken: v.string(), messageId: v.id("messages") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const m = await ctx.db.get(a.messageId);
    if (!m) return null;
    if (m.userId !== userId) {
      // Shared inboxes: members read the owner's messages.
      if (!(await threadAccess(ctx, userId, m.threadId))) return null;
    }
    const b = await bodyOf(ctx, m);
    return { messageId: m._id, text: b.text, html: b.html, inStorage: !!m.bodyBlob };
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
      .withIndex("by_user_direction_date", (i) => i.eq("userId", userId).eq("direction", "in"))
      .order("desc")
      .filter((x) => x.eq(x.field("reaction"), undefined))
      .take(10);
    return recent.map((m) => ({ id: m._id, threadId: m.threadId, from: m.from, subject: m.subject, date: m.date, addressId: m.addressId ?? null, folder: m.folder }));
  },
});

export const search = query({
  args: { sessionToken: v.string(), q: v.string(), addressId: v.optional(v.id("addresses")) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return { results: [], errors: [], scanned: 0 };
    const p = parseSearch(a.q);
    const REAL = ["inbox", "later", "aside", "snoozed", "screener", "spam", "archive", "trash"] as const;
    const folderFilter = (REAL as readonly string[]).includes(p.in ?? "") ? (p.in as (typeof REAL)[number]) : undefined;
    // alias: names one of my addresses — narrow by inbox when it matches exactly.
    let addressId = a.addressId;
    if (!addressId && p.alias.length === 1 && p.alias[0].includes("@")) {
      const found = await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", p.alias[0])).first();
      if (found && found.userId === userId) addressId = found._id;
    }
    let candidates: Doc<"messages">[];
    if (p.text) {
      candidates = await searchMessages(ctx, { userId, text: p.text, folder: folderFilter, addressId, hasAttachments: p.hasAttachment || undefined }, 160);
    } else {
      let q = ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", userId)).order("desc");
      if (addressId) q = q.filter((x) => x.eq(x.field("addressId"), addressId));
      candidates = await q.take(2000);
    }
    const seen = new Set<string>();
    const hits: { threadId: Id<"threads">; messageId: Id<"messages">; snippet: string; date: number }[] = [];
    const labelsOf = new Map<string, string[]>();
    for (const m of candidates) {
      if (seen.has(m.threadId) || m.reaction) continue;
      let labels: string[] | undefined;
      if (p.label.length) {
        if (!labelsOf.has(m.threadId)) labelsOf.set(m.threadId, (await ctx.db.get(m.threadId))?.labels ?? []);
        labels = labelsOf.get(m.threadId);
      }
      if (!matchesOperators(p, { ...m, recipientAddress: m.recipientAddress, labels })) continue;
      seen.add(m.threadId);
      hits.push({ threadId: m.threadId, messageId: m._id, snippet: m.snippet, date: m.date });
      if (hits.length >= 60) break;
    }
    const fetched = await Promise.all(hits.map((h) => ctx.db.get(h.threadId)));
    const results = [];
    for (let i = 0; i < hits.length; i++) {
      const t = fetched[i];
      if (t) results.push({ ...row(t), matchSnippet: hits[i].snippet, matchDate: hits[i].date });
    }
    return { results, errors: p.errors, scanned: candidates.length };
  },
});

// ---------- triage ----------

export async function setThreadFields(
  ctx: MutationCtx,
  t: Doc<"threads">,
  patch: Partial<
    Pick<
      Doc<"threads">,
      "folder" | "unread" | "starred" | "snoozedUntil" | "hiddenFromInbox" | "kind" | "bounced" | "followUpAt" | "noReply" | "labels"
    >
  >,
) {
  const now = Date.now();
  const threadPatch: Partial<Doc<"threads">> = { ...patch };
  if (patch.folder === "trash" && t.folder !== "trash") threadPatch.trashedAt = now;
  if (patch.folder && patch.folder !== "trash") threadPatch.trashedAt = undefined;
  if (patch.folder && patch.folder !== "snoozed" && !("snoozedUntil" in patch)) threadPatch.snoozedUntil = undefined;
  if (patch.folder && patch.folder !== "inbox" && !("noReply" in patch)) threadPatch.noReply = undefined;
  await ctx.db.patch(t._id, threadPatch);
  if (patch.folder !== undefined || patch.starred !== undefined || patch.unread !== undefined) {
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
    let done = 0;
    for (const t of ts) {
      if (a.folder === "archive" && ACTIVE.has(t.folder)) done++;
      // Moving back to the inbox on purpose brings it back from a sender inbox too.
      await setThreadFields(ctx, t, { folder: a.folder, ...(a.folder === "inbox" && t.hiddenFromInbox ? { hiddenFromInbox: undefined } : {}) });
    }
    if (ts[0]) await countDone(ctx, ts[0].userId, done);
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

/** H: out of the inbox until a chosen time. */
export const snooze = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), until: v.number() },
  handler: async (ctx, a) => {
    if (a.until <= Date.now() + 30_000) fail("Pick a time in the future.");
    if (a.until > Date.now() + 2 * 365 * DAY) fail("Snooze for at most two years.");
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) await setThreadFields(ctx, t, { folder: "snoozed", snoozedUntil: a.until });
    // Exact wake-up so snoozes return on time even with a low-frequency safety cron.
    if (ts.length) await ctx.scheduler.runAt(a.until, internal.mail.wakeDue, {});
  },
});

export const setLabels = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), add: v.optional(v.array(v.string())), remove: v.optional(v.array(v.string())) },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    const add = (a.add ?? []).map((l) => l.trim().slice(0, 40)).filter(Boolean);
    const remove = new Set((a.remove ?? []).map((l) => l.toLowerCase()));
    for (const t of ts) {
      const next = [...(t.labels ?? []).filter((l) => !remove.has(l.toLowerCase()))];
      for (const l of add) if (!next.some((x) => x.toLowerCase() === l.toLowerCase())) next.push(l);
      if (next.length > 20) fail("Twenty labels per thread is the limit.");
      await ctx.db.patch(t._id, { labels: next.length ? next : undefined });
    }
  },
});

/** M: move to another category (tab). Optionally remember it for everything from this sender. */
export const setKind = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), kind: kindV, forSender: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) {
      await ctx.db.patch(t._id, { kind: a.kind });
      if (a.forSender && t.lastFromAddress) await setListEntry(ctx, t.userId, t.lastFromAddress, "allow", a.kind);
    }
  },
});

/** Mark as spam blocks the sender; Not spam allows them and returns the thread. */
export const markSpam = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), spam: v.boolean() },
  handler: async (ctx, a) => {
    const ts = await ownedThreads(ctx, a.sessionToken, a.threadIds);
    for (const t of ts) {
      const sender = t.lastFromAddress ?? (await lastInbound(ctx, t._id))?.from.address;
      if (sender) await setListEntry(ctx, t.userId, sender, a.spam ? "block" : "allow");
      await setThreadFields(ctx, t, { folder: a.spam ? "spam" : "inbox" });
    }
  },
});

/** Screener: Y approves the sender (optionally into a category), N blocks them. Applies to everything waiting from them. */
export const screen = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), approve: v.boolean(), kind: v.optional(kindV) },
  handler: async (ctx, a) => {
    const [t] = await ownedThreads(ctx, a.sessionToken, [a.threadId]);
    if (!t) fail("That thread is gone.");
    const sender = t.lastFromAddress ?? (await lastInbound(ctx, t._id))?.from.address;
    if (!sender) fail("No sender to screen.");
    await setListEntry(ctx, t.userId, sender, a.approve ? "allow" : "block", a.approve ? a.kind : undefined);
    const waiting = await ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", t.userId).eq("folder", "screener")).take(500);
    let n = 0;
    for (const w of waiting) {
      if (w.lastFromAddress !== sender) continue;
      await setThreadFields(ctx, w, { folder: a.approve ? "inbox" : "spam", ...(a.approve && a.kind ? { kind: a.kind } : {}) });
      n++;
    }
    return { sender, moved: n };
  },
});

async function lastInbound(ctx: QueryCtx, threadId: Id<"threads">) {
  const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", threadId)).order("desc").take(20);
  return msgs.find((m) => m.direction === "in") ?? null;
}

/** Cron: snoozed threads come back; follow-ups with no reply come back with a badge. */
export const wakeDue = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, { now: at }) => {
    const now = at ?? Date.now();
    const snoozed = await ctx.db.query("threads").withIndex("by_snooze", (i) => i.gt("snoozedUntil", 0).lte("snoozedUntil", now)).take(200);
    for (const t of snoozed) {
      if (t.folder === "snoozed") await setThreadFields(ctx, t, { folder: "inbox", unread: true });
      else await ctx.db.patch(t._id, { snoozedUntil: undefined });
    }
    const follow = await ctx.db.query("threads").withIndex("by_followup", (i) => i.gt("followUpAt", 0).lte("followUpAt", now)).take(200);
    for (const t of follow) {
      const answered = (t.lastInboundAt ?? 0) > (t.lastSentAt ?? 0);
      if (!answered && t.folder !== "trash" && t.folder !== "spam") {
        await setThreadFields(ctx, t, { folder: "inbox", unread: true, followUpAt: undefined, noReply: true });
      } else {
        await ctx.db.patch(t._id, { followUpAt: undefined, ...(answered ? {} : { noReply: true }) });
      }
    }
    return { snoozed: snoozed.length, followUps: follow.length };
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

/** Batch dedupe check for reconciliation (1 query instead of 50 sequential action→query hops). */
export const seenBatch = internalQuery({
  args: { resendIds: v.array(v.string()) },
  handler: async (ctx, { resendIds }) => {
    const hits = await Promise.all(
      resendIds.map(async (id) => {
        const row = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", id)).first();
        return row ? id : null;
      }),
    );
    return hits.filter((x): x is string => x !== null);
  },
});

export const markSeen = internalMutation({
  args: { resendId: v.string(), userId: v.id("users"), outcome: v.string() },
  handler: async (ctx, a) => {
    const existing = await ctx.db.query("inboundSeen").withIndex("by_resend", (i) => i.eq("resendId", a.resendId)).first();
    if (existing) await ctx.db.patch(existing._id, { outcome: a.outcome, at: Date.now() });
    else await ctx.db.insert("inboundSeen", { ...a, at: Date.now() });
  },
});

const messageIn = inboundMessage;

/** Finds the thread a message belongs to: by headers, then (within 7 days, same people) by subject. */
export async function findThread(
  ctx: MutationCtx,
  m: { userId: Id<"users">; addressId?: Id<"addresses"> | null; references: string[]; inReplyTo?: string; subjectKey: string; date: number; from: Addr; to: Addr[]; cc: Addr[] },
): Promise<Doc<"threads"> | null> {
  const ids = [...(m.inReplyTo ? [m.inReplyTo] : []), ...[...m.references].reverse()];
  for (const id of ids) {
    const hits = await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", m.userId).eq("messageId", id)).collect();
    for (const hit of hits) {
      const t = await ctx.db.get(hit.threadId);
      if (t && (t.addressId ?? null) === (m.addressId ?? null)) return t;
    }
  }
  if (!m.subjectKey) return null;
  const key = participantsKey([m.from, ...m.to, ...m.cc]);
  const recent = await ctx.db
    .query("threads")
    .withIndex("by_subject", (i) => i.eq("userId", m.userId).eq("subjectKey", m.subjectKey).gte("lastMessageAt", m.date - SUBJECT_FALLBACK_MS))
    .order("desc")
    .take(10);
  // Subject fallback only joins young, small threads: a daily newsletter with a fixed subject would otherwise
  // join one thread forever and grow it past what can be read in one go.
  return (
    recent.find(
      (t) => t.participantsKey === key && (t.addressId ?? null) === (m.addressId ?? null) && t.messageCount < SUBJECT_FALLBACK_MAX && m.date - t._creationTime < SUBJECT_FALLBACK_SPAN_MS,
    ) ?? null
  );
}

export function mergeParticipants(existing: Addr[], add: Addr): Addr[] {
  return [add, ...existing.filter((p) => p.address !== add.address)].slice(0, 6);
}

/** Idempotent: a message with this Resend id or Message-ID is stored once. Classifies new mail on the way in. */
export type InboundResult = { stored: boolean; threadId: Id<"threads"> | null; folder?: string; forwardTo?: string[] };

/**
 * Writes one received message: dedupe, rules, threading, the message and its attachments, contacts. Used by
 * insertInbound (one message) and by the inbound queue's drain (many in one transaction).
 */
export async function applyInbound(ctx: MutationCtx, m: ObjectType<typeof inboundMessage>): Promise<InboundResult> {
  const dupe = await ctx.db.query("messages").withIndex("by_resend", (i) => i.eq("resendId", m.resendId)).first();
  if (dupe) return { stored: false, threadId: dupe.threadId };
  const sameId = await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", m.userId).eq("messageId", m.messageId)).first();
  if (sameId && sameId.direction === "in" && sameId.addressId === m.addressId) return { stored: false, threadId: sameId.threadId };

  // A reaction to a message we have: store it quietly on that thread, without new-mail state or a notification.
  if (m.reactionEmoji && m.inReplyTo) {
    const target = (await ctx.db.query("messages").withIndex("by_message_id", (i) => i.eq("userId", m.userId).eq("messageId", m.inReplyTo!)).collect()).find((x) => !x.reaction);
    const tt = target ? await ctx.db.get(target.threadId) : null;
    if (target && tt) {
      const { attachments: _a, kind: _k, subjectKey: _s, forceKind: _f, reactionEmoji, ...rest } = m;
      await insertMessage(ctx, {
        ...rest,
        fromAddress: m.from.address.toLowerCase(),
        fromDomain: domainOf(m.from.address),
        threadId: tt._id,
        direction: "in",
        hasAttachments: false,
        folder: tt.folder,
        unread: false,
        starred: tt.starred,
        reaction: { emoji: reactionEmoji, targetId: target._id },
      });
      return { stored: true, threadId: tt._id, folder: tt.folder, forwardTo: [] };
    }
  }
  const settings = await settingsFor(ctx, m.userId);
  const sender = m.from.address.toLowerCase();
  const entries = await listEntries(ctx, m.userId, sender);
  const allowed = entries.find((e) => e.list === "allow");
  const blocked = !allowed && entries.some((e) => e.list === "block");
  const kind = m.forceKind ?? allowed?.kind ?? m.kind;
  const visibleAtts = m.attachments.filter((a) => !a.inline);
  const mine = new Set((await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect()).map((a) => a.address));

  // Rules, in order. Later rules override earlier ones for "move".
  const rules = (await ctx.db.query("rules").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect()).filter((r) => r.enabled);
  const hit = rules.filter((r) => ruleMatches(r.when, { ...m, hasAttachments: visibleAtts.length > 0 }));
  for (const r of hit) await ctx.db.patch(r._id, { hits: r.hits + 1 });
  const act = {
    labels: hit.map((r) => r.then.label).filter((l): l is string => !!l),
    moveTo: hit.map((r) => r.then.moveTo).filter(Boolean).pop(),
    markRead: hit.some((r) => r.then.markRead),
    star: hit.some((r) => r.then.star),
    kind: hit.map((r) => r.then.kind).filter(Boolean).pop(),
    forwardTo: hit.map((r) => r.then.forwardTo).filter((f): f is string => !!f),
  };

  let t = await findThread(ctx, m);
  let threadId: Id<"threads">;
  let folder: Doc<"threads">["folder"];
  if (t) {
    threadId = t._id;
    const later = m.date >= t.lastMessageAt;
    // A new reply brings a done, snoozed or set-aside thread back. Reply later, Screener, spam and trash keep it.
    folder = t.folder === "archive" || t.folder === "snoozed" || t.folder === "aside" ? "inbox" : t.folder;
    if (act.moveTo && folder !== "trash" && folder !== "spam") folder = act.moveTo;
    await ctx.db.patch(t._id, {
      folder,
      unread: !act.markRead,
      participants: mergeParticipants(t.participants, m.from),
      messageCount: t.messageCount + 1,
      attachmentCount: t.attachmentCount + visibleAtts.length,
      lastMessageAt: Math.max(t.lastMessageAt, m.date),
      lastInboundAt: Math.max(t.lastInboundAt ?? 0, m.date),
      ...(later ? { snippet: m.snippet, lastFromAddress: sender } : {}),
      addressId: t.addressId ?? m.addressId,
      snoozedUntil: undefined,
      // A shared thread the team closed or was waiting on opens again.
      ...(t.teamStatus === "done" || t.teamStatus === "pending" ? { teamStatus: "open" as const } : {}),
      // An answer cancels the follow-up reminder.
      followUpAt: undefined,
      noReply: undefined,
      ...(act.star ? { starred: true } : {}),
      ...(act.kind ? { kind: act.kind } : {}),
      ...(act.labels.length ? { labels: [...new Set([...(t.labels ?? []), ...act.labels])] } : {}),
      ...(m.highlight ? { highlight: m.highlight } : {}),
    });
    if (folder !== t.folder) {
      const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t!._id)).collect();
      for (const x of msgs) await ctx.db.patch(x._id, { folder });
    }
    t = await ctx.db.get(t._id);
  } else {
    // New conversation: block list and spam score first, then the Screener, then rules.
    const contact = await ctx.db.query("contacts").withIndex("by_user", (i) => i.eq("userId", m.userId).eq("address", sender)).unique();
    const known = !!contact && (contact.sent > 0 || (contact.received > 0 && contact.createdAt < (settings.screenerSince ?? 0)));
    const address = m.addressId ? await ctx.db.get(m.addressId) : null;
    const screenerOn = address?.screener ?? settings.screener;
    if (blocked || (!allowed && (m.spam?.score ?? 0) >= SPAM_THRESHOLD)) folder = "spam";
    else if (screenerOn && !allowed && !known) folder = "screener";
    else folder = act.moveTo ?? "inbox";
    const hiders = (await ctx.db.query("senderInboxes").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect()).filter((x) => !x.keepInInbox);
    threadId = await ctx.db.insert("threads", {
      userId: m.userId,
      addressId: m.addressId,
      subject: m.subject || "(no subject)",
      subjectKey: m.subjectKey,
      participantsKey: participantsKey([m.from, ...m.to, ...m.cc]),
      participants: [m.from],
      snippet: m.snippet,
      kind: act.kind ?? kind,
      folder,
      starred: act.star,
      unread: !act.markRead,
      messageCount: 1,
      attachmentCount: visibleAtts.length,
      lastMessageAt: m.date,
      lastInboundAt: m.date,
      lastFromAddress: sender,
      ...(m.aliasId ? { aliasId: m.aliasId } : {}),
      ...(act.labels.length ? { labels: [...new Set(act.labels)] } : {}),
      ...(hiders.some((h) => matchesSender(h.match, sender)) ? { hiddenFromInbox: true } : {}),
      ...(folder === "trash" ? { trashedAt: Date.now() } : {}),
      ...(m.highlight ? { highlight: m.highlight } : {}),
    });
    t = await ctx.db.get(threadId);
  }
  const { attachments, kind: _k, subjectKey: _s, forceKind: _f, reactionEmoji: _r, ...msg } = m;
  const messageDocId = await insertMessage(ctx, {
    ...msg,
    fromAddress: sender,
    fromDomain: domainOf(sender),
    threadId,
    direction: "in",
    hasAttachments: visibleAtts.length > 0,
    folder: t!.folder,
    unread: !act.markRead,
    starred: t!.starred,
  });
  for (const a of attachments) await ctx.db.insert("attachments", { userId: m.userId, messageId: messageDocId, ...a, createdAt: Date.now() });
  if (t!.folder !== "spam") await touchContacts(ctx, m.userId, [m.from], "received", m.date, mine);
  await noteInbound(ctx, m.userId, sender, t!);
  if (act.forwardTo.length && t!.folder !== "spam") {
    await ctx.scheduler.runAfter(0, internal.mailActions.forwardByRule, { messageId: messageDocId, to: act.forwardTo });
  }
  return { stored: true, threadId, folder: t!.folder, forwardTo: act.forwardTo };
}

export const insertInbound = internalMutation({
  args: messageIn,
  handler: (ctx, m): Promise<InboundResult> => applyInbound(ctx, m),
});

/** One-off for data stored before Phase 2: indexable sender fields, thread senders and contacts. Run once: `npx convex run mail:backfillSenders`. */
export const backfillSenders = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("messages").paginate({ numItems: 200, cursor: cursor ?? null });
    const mineCache = new Map<string, Set<string>>();
    for (const m of page.page) {
      if (!m.fromAddress) {
        await ctx.db.patch(m._id, { fromAddress: m.from.address.toLowerCase(), fromDomain: domainOf(m.from.address) });
        // First pass over this message: count it toward contacts, so existing correspondents skip the Screener.
        if (!mineCache.has(m.userId)) mineCache.set(m.userId, new Set((await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect()).map((a) => a.address)));
        const mine = mineCache.get(m.userId)!;
        if (m.direction === "in") await touchContacts(ctx, m.userId, [m.from], "received", m.date, mine);
        else await touchContacts(ctx, m.userId, [...m.to, ...m.cc, ...m.bcc], "sent", m.date, mine);
      }
      if (m.direction === "in") {
        const t = await ctx.db.get(m.threadId);
        if (t && !t.lastFromAddress) await ctx.db.patch(t._id, { lastFromAddress: m.from.address.toLowerCase() });
      }
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.mail.backfillSenders, { cursor: page.continueCursor });
    return { done: page.isDone, count: page.page.length };
  },
});
