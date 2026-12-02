// Phase 6: the data side of the agent gateway (convex/agent.ts). Everything here is internal: agents never call it
// directly. Keys, usage windows, delegated sessions, thread selection, the activity log and undo.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ruleCondition, threadSnapshot } from "./schema";
import { matchesOperators, parseSearch, type ParsedSearch } from "./lib/searchQuery";
import { ruleMatches } from "./lib/rules";
import { setThreadFields } from "./mail";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const DELEGATED_SESSION_MS = 2 * 60_000;
export const SELECT_PAGE_MAX = 400;

export type AgentScope = Doc<"agentKeys">["scopes"][number];

// ---------- keys ----------

export function keyProblem(k: Doc<"agentKeys"> | null, now = Date.now()): string | null {
  if (!k) return "This agent key isn't valid. Create one in EchoMail › Settings › Agents.";
  if (k.revokedAt) return "This agent key was revoked. Create a new one in EchoMail › Settings › Agents.";
  if (k.expiresAt && k.expiresAt < now) return "This agent key expired. Create a new one in EchoMail › Settings › Agents.";
  return null;
}

export const resolveKey = internalQuery({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }) => {
    const k = await ctx.db.query("agentKeys").withIndex("by_hash", (i) => i.eq("keyHash", keyHash)).unique();
    const problem = keyProblem(k);
    if (problem || !k) return { ok: false as const, error: problem ?? "Invalid key." };
    const user = await ctx.db.get(k.userId);
    if (!user || user.deleting) return { ok: false as const, error: "This account is gone." };
    return {
      ok: true as const,
      keyId: k._id,
      userId: k.userId,
      username: user.username,
      name: k.name,
      scopes: k.scopes,
      sendHoldMinutes: k.sendHoldMinutes,
      sendsPerHour: k.sendsPerHour,
      expiresAt: k.expiresAt ?? null,
    };
  },
});

/**
 * Counts a call (per day) and, when `sends` > 0, takes that many sends from the hourly allowance.
 * Fixed windows: the hour starts at the first send in it and resets once it is over, however busy the key is.
 */
export const useKey = internalMutation({
  args: { keyId: v.id("agentKeys"), sends: v.optional(v.number()) },
  handler: async (ctx, { keyId, sends = 0 }) => {
    const k = await ctx.db.get(keyId);
    if (!k || keyProblem(k)) return { ok: false as const, error: keyProblem(k) ?? "Invalid key." };
    const now = Date.now();
    const day = Math.floor(now / DAY);
    const patch: Partial<Doc<"agentKeys">> = {
      lastUsedAt: now,
      usageDay: day,
      callsToday: k.usageDay === day ? (k.callsToday ?? 0) + 1 : 1,
    };
    if (sends > 0) {
      const inWindow = k.sendWindowStart !== undefined && now - k.sendWindowStart < HOUR;
      const used = inWindow ? (k.sendsInWindow ?? 0) : 0;
      if (used + sends > k.sendsPerHour) {
        await ctx.db.patch(k._id, patch);
        const retryMin = inWindow ? Math.ceil((k.sendWindowStart! + HOUR - now) / 60_000) : 60;
        return {
          ok: false as const,
          error: `This key may send ${k.sendsPerHour} emails an hour and has ${Math.max(0, k.sendsPerHour - used)} left. Try again in ${retryMin} min, or raise the limit in Settings › Agents.`,
        };
      }
      patch.sendWindowStart = inWindow ? k.sendWindowStart : now;
      patch.sendsInWindow = used + sends;
    }
    await ctx.db.patch(k._id, patch);
    return { ok: true as const };
  },
});

/** A session that exists for one gateway call. Its token never leaves the gateway action. */
export const openSession = internalMutation({
  args: { userId: v.id("users"), keyId: v.id("agentKeys"), keyName: v.string(), tokenHash: v.string() },
  handler: async (ctx, a) => {
    const now = Date.now();
    return ctx.db.insert("sessions", {
      userId: a.userId,
      tokenHash: a.tokenHash,
      device: `agent: ${a.keyName}`.slice(0, 120),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + DELEGATED_SESSION_MS,
      agentKeyId: a.keyId,
    });
  },
});

export const closeSession = internalMutation({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, { sessionId }) => {
    if (await ctx.db.get(sessionId)) await ctx.db.delete(sessionId);
  },
});

/** Cron: delegated sessions a crashed call left behind. */
export const sweepSessions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const s of await ctx.db.query("sessions").collect()) {
      if (s.agentKeyId && s.expiresAt < now) {
        await ctx.db.delete(s._id);
        n++;
      }
    }
    for (const c of await ctx.db.query("agentConfirms").collect()) if (c.expiresAt < now) await ctx.db.delete(c._id);
    return n;
  },
});

// ---------- confirm tokens (dry run, then confirm) ----------

export const issueConfirm = internalMutation({
  args: { keyId: v.id("agentKeys"), tokenHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.insert("agentConfirms", { ...a, expiresAt: Date.now() + 10 * 60_000 });
  },
});

/** Single use: true only for an unexpired token issued to this key for this exact selector and action. */
export const takeConfirm = internalMutation({
  args: { keyId: v.id("agentKeys"), tokenHash: v.string(), fingerprint: v.string() },
  handler: async (ctx, a) => {
    const c = await ctx.db.query("agentConfirms").withIndex("by_token", (i) => i.eq("tokenHash", a.tokenHash)).unique();
    if (!c) return false;
    await ctx.db.delete(c._id);
    return c.keyId === a.keyId && c.fingerprint === a.fingerprint && c.expiresAt > Date.now();
  },
});

// ---------- selecting threads ----------

/** One line per thread: what an agent needs to decide, nothing more. */
export function agentRow(t: Doc<"threads">) {
  const p = t.participants[0];
  return {
    id: t._id,
    subject: t.subject,
    from: t.lastFromAddress ?? p?.address ?? "",
    fromName: t.participants.find((x) => x.address === t.lastFromAddress)?.name ?? p?.name ?? null,
    snippet: t.snippet,
    kind: t.kind,
    folder: t.folder,
    unread: t.unread,
    starred: t.starred,
    labels: t.labels ?? [],
    messages: t.messageCount,
    files: t.attachmentCount,
    at: t.lastMessageAt,
    snoozedUntil: t.snoozedUntil ?? null,
    followUpAt: t.followUpAt ?? null,
    noReply: !!t.noReply,
    addressId: t.addressId ?? null,
  };
}
export type AgentRow = ReturnType<typeof agentRow>;

const REAL_FOLDERS = ["inbox", "later", "aside", "snoozed", "screener", "spam", "archive", "trash"] as const;
type RealFolder = (typeof REAL_FOLDERS)[number];
const isReal = (f: string | undefined): f is RealFolder => !!f && (REAL_FOLDERS as readonly string[]).includes(f);

const who = (a: { name?: string; address: string }) => `${a.name ?? ""} ${a.address}`.toLowerCase();

/** The operators a thread row can answer without reading its messages. */
function threadMatches(p: ParsedSearch, t: Doc<"threads">): boolean {
  if (p.from.length) {
    const senders = [...t.participants.map(who), (t.lastFromAddress ?? "").toLowerCase()].join(" ");
    if (!p.from.every((f) => senders.includes(f))) return false;
  }
  if (p.subject.length && !p.subject.every((s) => t.subject.toLowerCase().includes(s))) return false;
  if (p.label.length && !p.label.every((l) => (t.labels ?? []).some((x) => x.toLowerCase() === l))) return false;
  if (p.hasAttachment && t.attachmentCount === 0) return false;
  if (p.unread !== undefined && t.unread !== p.unread) return false;
  if (p.starred && !t.starred) return false;
  if (p.before !== undefined && t.lastMessageAt >= p.before) return false;
  if (p.after !== undefined && t.lastMessageAt < p.after) return false;
  return true;
}

async function messageLevelMatch(ctx: QueryCtx, p: ParsedSearch, t: Doc<"threads">): Promise<boolean> {
  if (!p.to.length && !p.with.length && !p.alias.length) return true;
  const only: ParsedSearch = { text: "", from: [], to: p.to, subject: [], alias: p.alias, with: p.with, label: [], errors: [], in: "all" };
  const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).take(50);
  return msgs.some((m) => matchesOperators(only, { ...m, recipientAddress: m.recipientAddress }));
}

/**
 * One page of threads matching a search in the app's own syntax, optionally inside one box.
 * Without free text and inside a box it walks threads (fast); otherwise it walks messages and groups them.
 * The gateway calls this repeatedly with the cursor and removes threads it already has.
 */
export const selectPage = internalQuery({
  args: {
    userId: v.id("users"),
    query: v.optional(v.string()),
    box: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
    numItems: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const p = parseSearch(a.query ?? "");
    if (p.errors.length) return { rows: [] as AgentRow[], cursor: null, isDone: true, scanned: 0, errors: p.errors };
    const numItems = Math.max(1, Math.min(SELECT_PAGE_MAX, a.numItems ?? 200));
    const box = a.box ?? p.in;
    if (a.box && a.box !== "all") p.in = a.box as ParsedSearch["in"];
    const opts = { cursor: a.cursor ?? null, numItems };
    const rows: AgentRow[] = [];

    if (!p.text && box && box !== "all" && box !== "drafts") {
      let q;
      if (box === "starred") q = ctx.db.query("threads").withIndex("by_starred", (i) => i.eq("userId", a.userId).eq("starred", true));
      else if (box === "sent") q = ctx.db.query("threads").withIndex("by_sent", (i) => i.eq("userId", a.userId).gt("lastSentAt", 0));
      else if (isReal(box)) q = ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", a.userId).eq("folder", box));
      else return { rows, cursor: null, isDone: true, scanned: 0, errors: [`${box} isn't a box.`] };
      const res = await q.order("desc").paginate(opts);
      for (const t of res.page) {
        if (box === "inbox" && t.hiddenFromInbox) continue;
        if ((box === "starred" || box === "sent") && t.folder === "trash") continue;
        if (!threadMatches(p, t)) continue;
        if (!(await messageLevelMatch(ctx, p, t))) continue;
        rows.push(agentRow(t));
      }
      return { rows, cursor: res.isDone ? null : res.continueCursor, isDone: res.isDone, scanned: res.page.length, errors: [] as string[] };
    }

    const folderFilter = isReal(p.in) ? p.in : undefined;
    const res = p.text
      ? await ctx.db
          .query("messages")
          .withSearchIndex("search", (s) => {
            let x = s.search("searchText", p.text).eq("userId", a.userId);
            if (folderFilter) x = x.eq("folder", folderFilter);
            if (p.hasAttachment) x = x.eq("hasAttachments", true);
            return x;
          })
          .paginate(opts)
      : await ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", a.userId)).order("desc").paginate(opts);
    const seen = new Set<string>();
    const threads = new Map<string, Doc<"threads"> | null>();
    for (const m of res.page) {
      if (seen.has(m.threadId)) continue;
      if (!threads.has(m.threadId)) threads.set(m.threadId, await ctx.db.get(m.threadId));
      const t = threads.get(m.threadId);
      if (!t || t.userId !== a.userId) continue;
      if (!matchesOperators(p, { ...m, recipientAddress: m.recipientAddress, labels: t.labels })) continue;
      if (p.in === "inbox" && t.hiddenFromInbox) continue;
      seen.add(m.threadId);
      rows.push(agentRow(t));
    }
    return { rows, cursor: res.isDone ? null : res.continueCursor, isDone: res.isDone, scanned: res.page.length, errors: [] as string[] };
  },
});

/** The rows for given ids, skipping any that aren't this user's. */
export const rowsFor = internalQuery({
  args: { userId: v.id("users"), threadIds: v.array(v.id("threads")) },
  handler: async (ctx, a) => {
    const out: AgentRow[] = [];
    for (const id of a.threadIds) {
      const t = await ctx.db.get(id);
      if (t && t.userId === a.userId) out.push(agentRow(t));
    }
    return out;
  },
});

// ---------- activity log & undo ----------

export const snapshots = internalQuery({
  args: { userId: v.id("users"), threadIds: v.array(v.id("threads")) },
  handler: async (ctx, a) => {
    const out = [];
    for (const id of a.threadIds) {
      const t = await ctx.db.get(id);
      if (!t || t.userId !== a.userId) continue;
      out.push({
        threadId: t._id,
        folder: t.folder,
        unread: t.unread,
        starred: t.starred,
        ...(t.labels ? { labels: t.labels } : {}),
        kind: t.kind,
        ...(t.snoozedUntil !== undefined ? { snoozedUntil: t.snoozedUntil } : {}),
        ...(t.hiddenFromInbox !== undefined ? { hiddenFromInbox: t.hiddenFromInbox } : {}),
        ...(t.followUpAt !== undefined ? { followUpAt: t.followUpAt } : {}),
      });
    }
    return out;
  },
});

export const logAction = internalMutation({
  args: {
    userId: v.id("users"),
    keyId: v.id("agentKeys"),
    keyName: v.string(),
    runId: v.optional(v.string()),
    tool: v.string(),
    summary: v.string(),
    count: v.number(),
    before: v.optional(v.array(threadSnapshot)),
  },
  handler: async (ctx, a) => {
    return ctx.db.insert("agentActions", { ...a, summary: a.summary.slice(0, 300), undoable: !!a.before?.length, at: Date.now() });
  },
});

async function restore(ctx: MutationCtx, userId: Id<"users">, before: Doc<"agentActions">["before"]) {
  let n = 0;
  for (const s of before ?? []) {
    const t = await ctx.db.get(s.threadId);
    if (!t || t.userId !== userId) continue; // deleted since
    await setThreadFields(ctx, t, {
      folder: s.folder as Doc<"threads">["folder"],
      unread: s.unread,
      starred: s.starred,
      snoozedUntil: s.snoozedUntil,
      hiddenFromInbox: s.hiddenFromInbox,
    });
    await ctx.db.patch(t._id, {
      labels: s.labels?.length ? s.labels : undefined,
      kind: s.kind as Doc<"threads">["kind"],
      followUpAt: s.followUpAt,
      ...(s.snoozedUntil !== undefined ? { snoozedUntil: s.snoozedUntil } : {}),
    });
    n++;
  }
  return n;
}

/** Undo one action, or everything one agent run did (newest first). Returns how many actions and threads. */
export async function undoActions(
  ctx: MutationCtx,
  a: { userId: Id<"users">; keyId?: Id<"agentKeys">; actionId?: Id<"agentActions">; runId?: string },
): Promise<{ actions: number; threads: number }> {
  {
    let list: Doc<"agentActions">[] = [];
    if (a.actionId) {
      const one = await ctx.db.get(a.actionId);
      if (one && one.userId === a.userId && (!a.keyId || one.keyId === a.keyId)) list = [one];
    } else if (a.runId && a.keyId) {
      const keyId = a.keyId;
      const runId = a.runId;
      list = await ctx.db.query("agentActions").withIndex("by_run", (i) => i.eq("keyId", keyId).eq("runId", runId)).order("desc").take(500);
    }
    let actions = 0;
    let threads = 0;
    for (const x of list) {
      if (!x.undoable || x.undoneAt) continue;
      threads += await restore(ctx, a.userId, x.before);
      await ctx.db.patch(x._id, { undoneAt: Date.now() });
      actions++;
    }
    return { actions, threads };
  }
}

export const undo = internalMutation({
  args: { userId: v.id("users"), keyId: v.optional(v.id("agentKeys")), actionId: v.optional(v.id("agentActions")), runId: v.optional(v.string()) },
  handler: (ctx, a) => undoActions(ctx, a),
});

export const activity = internalQuery({
  args: { userId: v.id("users"), keyId: v.optional(v.id("agentKeys")), limit: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const n = Math.max(1, Math.min(200, a.limit ?? 30));
    const keyId = a.keyId;
    const rows = keyId
      ? await ctx.db.query("agentActions").withIndex("by_key", (i) => i.eq("keyId", keyId)).order("desc").take(n)
      : await ctx.db.query("agentActions").withIndex("by_user", (i) => i.eq("userId", a.userId)).order("desc").take(n);
    return rows.map((x) => ({ id: x._id, tool: x.tool, summary: x.summary, count: x.count, runId: x.runId ?? null, undoable: x.undoable && !x.undoneAt, undoneAt: x.undoneAt ?? null, at: x.at, keyName: x.keyName }));
  },
});

// ---------- things the app has no single function for ----------

/** Follow-up on threads I'm waiting on: back in the inbox with "No reply yet" if nobody answers in `days`. 0 clears it. */
export const setFollowUp = internalMutation({
  args: { userId: v.id("users"), threadIds: v.array(v.id("threads")), days: v.number() },
  handler: async (ctx, a) => {
    const days = Math.max(0, Math.min(60, Math.round(a.days)));
    let n = 0;
    for (const id of a.threadIds) {
      const t = await ctx.db.get(id);
      if (!t || t.userId !== a.userId) continue;
      await ctx.db.patch(t._id, { followUpAt: days ? Date.now() + days * DAY : undefined, noReply: undefined });
      n++;
    }
    return n;
  },
});

/** Which recent messages a rule would catch, without saving it. */
export const testRule = internalQuery({
  args: { userId: v.id("users"), when: ruleCondition, scan: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const scan = Math.max(50, Math.min(3000, a.scan ?? 1000));
    const msgs = await ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", a.userId)).order("desc").take(scan);
    const hits = new Map<string, number>();
    for (const m of msgs) {
      if (m.direction !== "in") continue;
      if (!ruleMatches(a.when, { ...m, hasAttachments: m.hasAttachments })) continue;
      hits.set(m.threadId, (hits.get(m.threadId) ?? 0) + 1);
    }
    const rows: AgentRow[] = [];
    for (const id of [...hits.keys()].slice(0, 200)) {
      const t = await ctx.db.get(id as Id<"threads">);
      if (t) rows.push(agentRow(t));
    }
    return { scanned: msgs.length, threads: hits.size, sample: rows };
  },
});

/** Inbound messages newer than `since`, optionally narrowed by a search; for wait_for_mail. */
export const inboundSince = internalQuery({
  args: { userId: v.id("users"), since: v.number(), query: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const p = parseSearch(a.query ?? "");
    if (!p.in) p.in = "all";
    const words = p.text.toLowerCase().split(/\s+/).filter(Boolean);
    const msgs = await ctx.db
      .query("messages")
      .withIndex("by_user_date", (i) => i.eq("userId", a.userId).gt("date", a.since))
      .order("desc")
      .take(100);
    const out = [];
    for (const m of msgs) {
      if (m.direction !== "in") continue;
      if (!matchesOperators(p, { ...m, recipientAddress: m.recipientAddress })) continue;
      if (words.length) {
        const hay = (m.searchText ?? `${m.subject} ${m.text ?? ""}`).toLowerCase();
        if (!words.every((w) => hay.includes(w))) continue;
      }
      out.push({ messageId: m._id, threadId: m.threadId, from: m.from, subject: m.subject, date: m.date, recipient: m.recipientAddress ?? null });
    }
    return out;
  },
});

/** Every label in use, with thread counts, across all folders (the sidebar only shows inbox labels). */
export const labels = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, a) => {
    const counts = new Map<string, { label: string; threads: number; inInbox: number }>();
    let scanned = 0;
    for await (const t of ctx.db.query("threads").withIndex("by_folder", (i) => i.eq("userId", a.userId))) {
      if (++scanned > 20_000) break;
      for (const l of t.labels ?? []) {
        const k = l.toLowerCase();
        const c = counts.get(k) ?? { label: l, threads: 0, inInbox: 0 };
        c.threads++;
        if (t.folder === "inbox") c.inInbox++;
        counts.set(k, c);
      }
    }
    return [...counts.values()].sort((x, y) => x.label.localeCompare(y.label));
  },
});
