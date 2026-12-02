// Phase 6: the agent gateway. The local MCP server calls only `agent.call` with an agent key.
// The key is checked here, the op's scope is checked here, and then the app's own functions run through a
// delegated session that exists for this one call and never leaves Convex. Agents get exactly the app's behaviour.
import { ConvexError, v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { randomToken, sha256Hex } from "./lib/crypto";
import { bodyText } from "./lib/agentText";
import { domainOf, parseAddressList } from "./lib/mail";
import { fillTemplate, firstNameOf } from "./lib/templates";
import type { AgentRow, AgentScope } from "./agentData";

// ---------- limits ----------

const SELECT_MAX = 5000; // threads per bulk call
const CONFIRM_OVER = 50; // more than this many threads needs a dry run first
const CHUNK = 100; // threads per app mutation
const LOG_CHUNK = 1000; // threads per activity-log entry (document size)
const READ_MAX = 25; // threads per read_threads
const MERGE_MAX = 200; // recipients per mail_merge

// ---------- plumbing ----------

class AgentError extends Error {}
const bad = (msg: string): never => {
  throw new AgentError(msg);
};

type Key = { keyId: Id<"agentKeys">; userId: Id<"users">; username: string; name: string; scopes: AgentScope[]; sendHoldMinutes: number; sendsPerHour: number; expiresAt: number | null };

type Call = {
  ctx: ActionCtx;
  key: Key;
  runId?: string;
  /** The delegated session token, opened on first use. */
  token: () => Promise<string>;
  log: (o: { tool: string; summary: string; count: number; before?: Snapshot[] }) => Promise<Id<"agentActions">[]>;
};
type Snapshot = Doc<"agentActions">["before"] extends (infer T)[] | undefined ? T : never;

type Args = Record<string, unknown>;
const obj = (x: unknown): Args => (x && typeof x === "object" && !Array.isArray(x) ? (x as Args) : {});
const str = (a: Args, k: string, max = 10_000): string | undefined => {
  const x = a[k];
  if (x === undefined || x === null) return undefined;
  if (typeof x !== "string") bad(`${k} must be text.`);
  if ((x as string).length > max) bad(`${k} is too long.`);
  return x as string;
};
const need = (a: Args, k: string, max?: number): string => str(a, k, max) ?? bad(`${k} is required.`);
const num = (a: Args, k: string): number | undefined => {
  const x = a[k];
  if (x === undefined || x === null) return undefined;
  if (typeof x !== "number" || !Number.isFinite(x)) bad(`${k} must be a number.`);
  return x as number;
};
const bool = (a: Args, k: string): boolean | undefined => {
  const x = a[k];
  if (x === undefined || x === null) return undefined;
  if (typeof x !== "boolean") bad(`${k} must be true or false.`);
  return x as boolean;
};
const strs = (a: Args, k: string, max = 500): string[] | undefined => {
  const x = a[k];
  if (x === undefined || x === null) return undefined;
  if (!Array.isArray(x) || x.some((y) => typeof y !== "string")) bad(`${k} must be a list of text.`);
  if ((x as string[]).length > max) bad(`${k} has more than ${max} items.`);
  return x as string[];
};
const ids = <T extends TableNames>(a: Args, k: string, max = SELECT_MAX) => strs(a, k, max) as Id<T>[] | undefined;

function errorText(e: unknown): string {
  if (e instanceof AgentError) return e.message;
  if (e instanceof ConvexError) {
    const d = e.data as { message?: string } | string;
    return typeof d === "string" ? d : (d?.message ?? "Something went wrong.");
  }
  const m = e instanceof Error ? e.message : String(e);
  // Validator errors name the argument; keep them, drop stack noise.
  return m.split("\n")[0].replace(/^\[CONVEX [^\]]+\]\s*/, "").replace(/^Uncaught (ConvexError|Error):\s*/, "") || "Something went wrong.";
}

function requireScope(k: Key, ...scopes: AgentScope[]) {
  for (const s of scopes) if (!k.scopes.includes(s)) bad(`This key doesn't have the "${s}" permission. The owner can add it in EchoMail › Settings › Agents.`);
}

/** Results of an app action that answers `{ ok: false, error }` instead of throwing. */
function unwrap<T>(r: T): Exclude<T, { ok: false }> {
  const x = r as unknown as { ok?: boolean; error?: string };
  if (x && x.ok === false) bad(x.error ?? "That didn't work.");
  return r as Exclude<T, { ok: false }>;
}

// ---------- selecting threads ----------

type Selector = { threadIds?: Id<"threads">[]; query?: string; box?: string; limit?: number };

function selectorOf(x: unknown): Selector {
  const a = obj(x);
  const s: Selector = { threadIds: ids<"threads">(a, "threadIds"), query: str(a, "query", 1000), box: str(a, "box", 20), limit: num(a, "limit") };
  if (!s.threadIds?.length && !s.query && !s.box) bad("Give threadIds, or a query and/or box to pick threads by.");
  return s;
}

async function collect(c: Call, sel: Selector, max: number, cursor?: string | null) {
  if (sel.threadIds?.length) {
    const rows: AgentRow[] = [];
    for (let i = 0; i < sel.threadIds.length; i += 500) rows.push(...(await c.ctx.runQuery(internal.agentData.rowsFor, { userId: c.key.userId, threadIds: sel.threadIds.slice(i, i + 500) })));
    return { rows: rows.slice(0, max), cursor: null as string | null, isDone: true, scanned: rows.length, errors: [] as string[] };
  }
  const rows: AgentRow[] = [];
  const seen = new Set<string>();
  let cur = cursor ?? null;
  let isDone = false;
  let scanned = 0;
  for (let loops = 0; rows.length < max && loops < 400; loops++) {
    const page = await c.ctx.runQuery(internal.agentData.selectPage, {
      userId: c.key.userId,
      query: sel.query,
      box: sel.box,
      cursor: cur,
      numItems: Math.min(400, Math.max(25, max - rows.length)),
    });
    if (page.errors.length) bad(page.errors.join(" "));
    scanned += page.scanned;
    for (const r of page.rows) {
      if (seen.has(r.id) || rows.length >= max) continue;
      seen.add(r.id);
      rows.push(r);
    }
    cur = page.cursor;
    isDone = page.isDone;
    if (isDone || scanned > 60_000) break;
  }
  return { rows, cursor: isDone ? null : cur, isDone, scanned, errors: [] as string[] };
}

function topCounts(rows: AgentRow[], keyOf: (r: AgentRow) => string | string[], top = 10) {
  const m = new Map<string, { n: number; unread: number }>();
  for (const r of rows) {
    const ks = keyOf(r);
    for (const k of Array.isArray(ks) ? ks : [ks]) {
      const e = m.get(k) ?? { n: 0, unread: 0 };
      e.n++;
      if (r.unread) e.unread++;
      m.set(k, e);
    }
  }
  return [...m.entries()]
    .sort((x, y) => y[1].n - x[1].n)
    .slice(0, top)
    .map(([key, e]) => ({ key, threads: e.n, unread: e.unread }));
}

/** A big or destructive change: return a preview and a single-use token unless a valid token came with it. */
async function gate(c: Call, tool: string, payload: unknown, rows: AgentRow[], confirmToken: string | undefined, always = false) {
  if (!always && rows.length <= CONFIRM_OVER) return null;
  const fingerprint = await sha256Hex(JSON.stringify([tool, payload]));
  if (confirmToken) {
    const ok = await c.ctx.runMutation(internal.agentData.takeConfirm, { keyId: c.key.keyId, tokenHash: await sha256Hex(confirmToken), fingerprint });
    if (ok) return null;
    bad("That confirmToken is expired, used, or was issued for a different change. Call again without it to get a fresh preview.");
  }
  const token = randomToken(18);
  await c.ctx.runMutation(internal.agentData.issueConfirm, { keyId: c.key.keyId, tokenHash: await sha256Hex(token), fingerprint });
  return {
    dryRun: true,
    tool,
    matched: rows.length,
    capped: rows.length >= SELECT_MAX,
    topSenders: topCounts(rows, (r) => r.from || "(unknown)"),
    folders: topCounts(rows, (r) => r.folder),
    sample: rows.slice(0, 10),
    confirmToken: token,
    next: `Nothing changed yet. Show this to the person if unsure, then call ${tool} again with the same arguments plus confirmToken (valid 10 minutes, once).`,
  };
}

async function snapshotsOf(c: Call, threadIds: Id<"threads">[]): Promise<Snapshot[]> {
  const out: Snapshot[] = [];
  for (let i = 0; i < threadIds.length; i += 300) out.push(...(await c.ctx.runQuery(internal.agentData.snapshots, { userId: c.key.userId, threadIds: threadIds.slice(i, i + 300) })));
  return out;
}

// ---------- triage ----------

type TriageAction =
  | { type: "done" | "inbox" | "later" | "aside" | "trash" | "spam" | "not_spam" | "read" | "unread" | "star" | "unstar" }
  | { type: "snooze"; until: number }
  | { type: "labels"; add?: string[]; remove?: string[] }
  | { type: "category"; kind: "person" | "newsletter" | "record" | "update"; forSender?: boolean }
  | { type: "follow_up"; days: number };

const KINDS = ["person", "newsletter", "record", "update"] as const;

function triageActionOf(x: unknown): TriageAction {
  const a = obj(x);
  const type = need(a, "type", 20);
  switch (type) {
    case "done":
    case "inbox":
    case "later":
    case "aside":
    case "trash":
    case "spam":
    case "not_spam":
    case "read":
    case "unread":
    case "star":
    case "unstar":
      return { type };
    case "snooze": {
      const until = num(a, "until") ?? bad("snooze needs `until` (epoch milliseconds).");
      return { type, until };
    }
    case "labels": {
      const add = strs(a, "add", 20);
      const remove = strs(a, "remove", 20);
      if (!add?.length && !remove?.length) bad("labels needs `add` and/or `remove`.");
      return { type, add, remove };
    }
    case "category": {
      const kind = need(a, "kind", 20);
      if (!(KINDS as readonly string[]).includes(kind)) bad(`kind must be one of ${KINDS.join(", ")}.`);
      return { type, kind: kind as (typeof KINDS)[number], forSender: bool(a, "forSender") };
    }
    case "follow_up":
      return { type, days: num(a, "days") ?? bad("follow_up needs `days` (0 clears it).") };
    default:
      return bad(`Unknown action "${type}". Use done, inbox, later, aside, snooze, trash, spam, not_spam, read, unread, star, unstar, labels, category or follow_up.`);
  }
}

function describe(t: TriageAction): string {
  switch (t.type) {
    case "done":
      return "marked done";
    case "inbox":
      return "moved to the inbox";
    case "later":
      return "moved to Reply later";
    case "aside":
      return "set aside";
    case "trash":
      return "moved to the trash";
    case "spam":
      return "marked as spam";
    case "not_spam":
      return "marked not spam";
    case "read":
      return "marked read";
    case "unread":
      return "marked unread";
    case "star":
      return "starred";
    case "unstar":
      return "unstarred";
    case "snooze":
      return `snoozed until ${new Date(t.until).toISOString()}`;
    case "labels":
      return `labels ${[...(t.add ?? []).map((l) => `+${l}`), ...(t.remove ?? []).map((l) => `-${l}`)].join(" ")}`;
    case "category":
      return `moved to ${t.kind}${t.forSender ? " (and their future mail)" : ""}`;
    case "follow_up":
      return t.days ? `follow-up in ${t.days} days` : "follow-up cleared";
  }
}

async function applyTriage(c: Call, t: TriageAction, threadIds: Id<"threads">[]) {
  const sessionToken = await c.token();
  const m = c.ctx;
  for (let i = 0; i < threadIds.length; i += CHUNK) {
    const chunk = threadIds.slice(i, i + CHUNK);
    switch (t.type) {
      case "done":
        await m.runMutation(api.mail.move, { sessionToken, threadIds: chunk, folder: "archive" });
        break;
      case "inbox":
      case "later":
      case "aside":
      case "trash":
        await m.runMutation(api.mail.move, { sessionToken, threadIds: chunk, folder: t.type });
        break;
      case "spam":
      case "not_spam":
        await m.runMutation(api.mail.markSpam, { sessionToken, threadIds: chunk, spam: t.type === "spam" });
        break;
      case "read":
      case "unread":
        await m.runMutation(api.mail.setUnread, { sessionToken, threadIds: chunk, unread: t.type === "unread" });
        break;
      case "star":
      case "unstar":
        await m.runMutation(api.mail.star, { sessionToken, threadIds: chunk, starred: t.type === "star" });
        break;
      case "snooze":
        await m.runMutation(api.mail.snooze, { sessionToken, threadIds: chunk, until: t.until });
        break;
      case "labels":
        await m.runMutation(api.mail.setLabels, { sessionToken, threadIds: chunk, add: t.add, remove: t.remove });
        break;
      case "category":
        await m.runMutation(api.mail.setKind, { sessionToken, threadIds: chunk, kind: t.kind, forSender: t.forSender });
        break;
      case "follow_up":
        await m.runMutation(internal.agentData.setFollowUp, { userId: c.key.userId, threadIds: chunk, days: t.days });
        break;
    }
  }
}

// ---------- drafts & sending ----------

async function senderIds(c: Call, from: string | undefined) {
  if (!from) return {};
  const sessionToken = await c.token();
  const want = from.trim().toLowerCase();
  const addrs = await c.ctx.runQuery(api.domains.addresses, { sessionToken });
  const a = addrs.find((x) => x.address.toLowerCase() === want);
  if (a) return { fromAddressId: a.id as Id<"addresses">, fromAliasId: null };
  const aliases = await c.ctx.runQuery(api.aliases.sendable, { sessionToken });
  const al = aliases.find((x) => x.address.toLowerCase() === want);
  if (al) return { fromAliasId: al.id as Id<"aliases"> };
  return bad(`${from} isn't one of your addresses or aliases. Call whoami to see what you can send from.`);
}

async function draftView(c: Call, draftId: Id<"drafts">) {
  return c.ctx.runQuery(api.drafts.get, { sessionToken: await c.token(), draftId });
}

function recipientCount(d: { to: string; cc: string; bcc: string }) {
  return parseAddressList(d.to).length + parseAddressList(d.cc).length + parseAddressList(d.bcc).length;
}

/** Sends under the key's policy: held under Scheduled for its hold minutes, or now when the hold is 0. */
async function sendDraft(c: Call, draftId: Id<"drafts">, at: number | undefined, countSends = true) {
  requireScope(c.key, "send");
  const sessionToken = await c.token();
  const d = await draftView(c, draftId);
  if (!d) bad("That draft is gone.");
  const n = Math.max(1, recipientCount(d!));
  if (countSends) {
    const r = await c.ctx.runMutation(internal.agentData.useKey, { keyId: c.key.keyId, sends: n });
    if (!r.ok) bad(r.error);
  }
  const now = Date.now();
  const holdUntil = c.key.sendHoldMinutes > 0 ? now + c.key.sendHoldMinutes * 60_000 : 0;
  const when = Math.max(at ?? 0, holdUntil);
  if (when) {
    const q = await c.ctx.runMutation(api.drafts.queueSend, { sessionToken, draftId, at: Math.max(when, now + 60_000) });
    return { status: "scheduled" as const, sendAt: q.sendAt, note: "It waits under Scheduled in EchoMail; cancel_send stops it." };
  }
  const r = unwrap(await c.ctx.runAction(api.sendActions.send, { sessionToken, draftId }));
  return { status: "sent" as const, threadId: r.threadId };
}

// ---------- ops ----------

type Op = { scopes: AgentScope[]; run: (c: Call, a: Args) => Promise<unknown> };

const BOXES = ["inbox", "later", "aside", "snoozed", "screener", "spam", "archive", "trash", "starred", "sent", "all"];

const OPS: Record<string, Op> = {
  // ----- look -----
  whoami: {
    scopes: [],
    run: async (c) => {
      const sessionToken = await c.token();
      const [addresses, aliases, settings] = await Promise.all([
        c.ctx.runQuery(api.domains.addresses, { sessionToken }),
        c.ctx.runQuery(api.aliases.sendable, { sessionToken }),
        c.ctx.runQuery(api.settings.get, { sessionToken }),
      ]);
      return {
        user: c.key.username,
        key: { name: c.key.name, scopes: c.key.scopes, sendHoldMinutes: c.key.sendHoldMinutes, sendsPerHour: c.key.sendsPerHour, expiresAt: c.key.expiresAt },
        sendFrom: [
          ...addresses.map((a) => ({ address: a.address, name: a.displayName, canSend: a.canSend, kind: "address" })),
          ...aliases.map((a) => ({ address: a.address, name: a.label, canSend: a.canSend, kind: "alias" })),
        ],
        screener: settings?.screener ?? null,
        sending: c.key.scopes.includes("send")
          ? c.key.sendHoldMinutes > 0
            ? `send holds each email under Scheduled for ${c.key.sendHoldMinutes} min (cancel_send stops it), then it goes out. At most ${c.key.sendsPerHour} recipients an hour.`
            : `send delivers immediately and can't be recalled. At most ${c.key.sendsPerHour} recipients an hour.`
          : "This key can't send: write drafts and the person sends them from EchoMail.",
      };
    },
  },

  overview: {
    scopes: ["read"],
    run: async (c) => {
      const sessionToken = await c.token();
      const [counts, usage, drafts] = await Promise.all([
        c.ctx.runQuery(api.mail.counts, { sessionToken }),
        c.ctx.runQuery(api.usage.status, { sessionToken }),
        c.ctx.runQuery(api.drafts.list, { sessionToken }),
      ]);
      const soon = await collect(c, { box: "snoozed" }, 200);
      const day = Date.now() + 86_400_000;
      return {
        counts: counts ? { ...counts, labels: await c.ctx.runQuery(internal.agentData.labels, { userId: c.key.userId }) } : counts,
        snoozedBackWithin24h: soon.rows.filter((r) => r.snoozedUntil && r.snoozedUntil < day).length,
        scheduled: drafts.filter((d) => d.sendAt).map((d) => ({ draftId: d.id, to: d.to, subject: d.subject, sendAt: d.sendAt })),
        resendQuotaWarning: usage,
      };
    },
  },

  list_threads: {
    scopes: ["read"],
    run: async (c, a) => {
      const box = str(a, "box", 20) ?? "inbox";
      if (!BOXES.includes(box)) bad(`box must be one of ${BOXES.join(", ")}.`);
      const label = str(a, "label", 40);
      const kinds = strs(a, "kinds", 4);
      const limit = Math.max(1, Math.min(100, num(a, "limit") ?? 30));
      const query = label ? `label:"${label}"` : undefined;
      const res = await collect(c, { box, query }, limit * (kinds?.length ? 4 : 1), str(a, "cursor", 2000));
      const rows = kinds?.length ? res.rows.filter((r) => kinds.includes(r.kind)).slice(0, limit) : res.rows;
      return { threads: rows, cursor: res.cursor, more: !res.isDone };
    },
  },

  search: {
    scopes: ["read"],
    run: async (c, a) => {
      const query = need(a, "query", 1000);
      const box = str(a, "box", 20);
      const limit = Math.max(1, Math.min(200, num(a, "limit") ?? 30));
      const res = await collect(c, { query, box }, limit, str(a, "cursor", 2000));
      return { threads: res.rows, cursor: res.cursor, more: !res.isDone, scanned: res.scanned };
    },
  },

  read_threads: {
    scopes: ["read"],
    run: async (c, a) => {
      const threadIds = ids<"threads">(a, "threadIds", READ_MAX) ?? bad("threadIds is required.");
      const maxChars = Math.max(200, Math.min(100_000, num(a, "maxChars") ?? 6000));
      const stripQuotes = bool(a, "stripQuotes") ?? true;
      const lastN = num(a, "lastMessages");
      const sessionToken = await c.token();
      const out = [];
      for (const threadId of threadIds) {
        const t = await c.ctx.runQuery(api.mail.thread, { sessionToken, threadId });
        if (!t) {
          out.push({ id: threadId, error: "not found" });
          continue;
        }
        const msgs = lastN ? t.messages.slice(-Math.max(1, lastN)) : t.messages;
        const messages = [];
        for (const m of msgs) {
          let html = m.html;
          if (!m.text && !html && m.bodyInStorage) {
            const r = await c.ctx.runAction(api.files.loadBody, { sessionToken, messageId: m.id });
            if (r.ok) html = r.html;
          }
          const body = bodyText({ text: m.text, html }, { stripQuotes, maxChars });
          messages.push({
            id: m.id,
            direction: m.direction,
            from: m.from,
            to: m.to,
            cc: m.cc,
            replyTo: m.replyTo,
            date: m.date,
            subject: m.subject,
            body: body.text,
            truncated: body.truncated,
            auth: m.auth,
            spam: m.spam,
            attachments: m.attachments.filter((x) => !x.inline).map((x) => ({ id: x.id, filename: x.filename, contentType: x.contentType, size: x.size })),
            unsubscribe: m.unsubscribe ? { available: true, done: !!m.unsubscribedAt } : null,
            invite: m.invite,
            sentBy: m.sentBy,
          });
        }
        const { messages: _all, alias, ...row } = t;
        out.push({ ...row, alias: alias ? { address: alias.address, label: alias.label, on: alias.on } : null, messages, omittedMessages: t.messages.length - msgs.length });
      }
      if (bool(a, "markRead")) {
        requireScope(c.key, "organize");
        await c.ctx.runMutation(api.mail.setUnread, { sessionToken, threadIds, unread: false });
      }
      return { threads: out };
    },
  },

  get_attachments: {
    scopes: ["read"],
    run: async (c, a) => {
      const attachmentIds = ids<"attachments">(a, "attachmentIds", 50) ?? bad("attachmentIds is required.");
      const sessionToken = await c.token();
      const meta = await c.ctx.runQuery(internal.fileData.ownedAttachments, { userId: c.key.userId, ids: attachmentIds });
      const r = unwrap(await c.ctx.runAction(api.files.signedUrls, { sessionToken, attachmentIds, download: true }));
      return { files: meta.map((m) => ({ id: m.id, filename: m.filename, url: r.urls[m.id] ?? null })), expiresAt: r.expiresAt };
    },
  },

  aggregate: {
    scopes: ["read"],
    run: async (c, a) => {
      const sel = selectorOf(a.selector);
      const by = str(a, "by", 20) ?? "sender";
      const top = Math.max(1, Math.min(200, num(a, "top") ?? 25));
      const res = await collect(c, sel, Math.min(SELECT_MAX, sel.limit ?? SELECT_MAX));
      const keyOf: Record<string, (r: AgentRow) => string | string[]> = {
        sender: (r) => r.from || "(unknown)",
        domain: (r) => (r.from ? domainOf(r.from) : "(unknown)"),
        kind: (r) => r.kind,
        folder: (r) => r.folder,
        label: (r) => (r.labels.length ? r.labels : ["(none)"]),
        month: (r) => new Date(r.at).toISOString().slice(0, 7),
      };
      if (!keyOf[by]) bad(`by must be one of ${Object.keys(keyOf).join(", ")}.`);
      return { by, threads: res.rows.length, capped: res.rows.length >= SELECT_MAX, groups: topCounts(res.rows, keyOf[by], top) };
    },
  },

  contacts: {
    scopes: ["read"],
    run: async (c, a) => {
      const sessionToken = await c.token();
      const address = str(a, "address", 254);
      if (address) return c.ctx.runQuery(api.people.contact, { sessionToken, address });
      const sort = str(a, "sort", 10) as "recent" | "most" | "name" | undefined;
      const r = await c.ctx.runQuery(api.people.contacts, { sessionToken, q: str(a, "q", 200), sort });
      const limit = Math.max(1, Math.min(500, num(a, "limit") ?? 50));
      return r ? { total: r.total, contacts: r.rows.slice(0, limit) } : null;
    },
  },

  drafts: {
    scopes: ["read"],
    run: async (c, a) => {
      const draftId = str(a, "draftId", 64) as Id<"drafts"> | undefined;
      if (draftId) return draftView(c, draftId);
      return { drafts: await c.ctx.runQuery(api.drafts.list, { sessionToken: await c.token() }) };
    },
  },

  config: {
    scopes: ["read"],
    run: async (c, a) => {
      const what = need(a, "what", 30);
      const sessionToken = await c.token();
      switch (what) {
        case "rules":
          return c.ctx.runQuery(api.rules.list, { sessionToken });
        case "aliases":
          return c.ctx.runQuery(api.aliases.list, { sessionToken });
        case "outside_mailboxes":
          return c.ctx.runQuery(api.aliases.destinations, { sessionToken });
        case "sender_inboxes":
          return c.ctx.runQuery(api.senderInboxes.list, { sessionToken });
        case "templates":
          return c.ctx.runQuery(api.templates.list, { sessionToken });
        case "splits":
          return c.ctx.runQuery(api.splits.list, { sessionToken });
        case "settings":
          return c.ctx.runQuery(api.settings.get, { sessionToken });
        case "sender_lists":
          return c.ctx.runQuery(api.people.lists, { sessionToken });
        case "labels":
          return { labels: await c.ctx.runQuery(internal.agentData.labels, { userId: c.key.userId }), note: "Labels exist by being on threads; add one with update_threads (labels) or a rule." };
        case "addresses":
          return c.ctx.runQuery(api.domains.addresses, { sessionToken });
        default:
          return bad("what must be one of rules, aliases, outside_mailboxes, sender_inboxes, templates, splits, settings, sender_lists, labels, addresses.");
      }
    },
  },

  activity: {
    scopes: ["read"],
    run: async (c, a) => ({ actions: await c.ctx.runQuery(internal.agentData.activity, { userId: c.key.userId, keyId: c.key.keyId, limit: num(a, "limit") }) }),
  },

  messages_since: {
    scopes: ["read"],
    run: async (c, a) => ({
      now: Date.now(),
      messages: await c.ctx.runQuery(internal.agentData.inboundSince, { userId: c.key.userId, since: num(a, "since") ?? Date.now() - 60_000, query: str(a, "query", 1000) }),
    }),
  },

  test_rule: {
    scopes: ["read"],
    run: async (c, a) => {
      const when = obj(a.when);
      return c.ctx.runQuery(internal.agentData.testRule, {
        userId: c.key.userId,
        when: { from: str(when, "from", 200), to: str(when, "to", 200), subject: str(when, "subject", 200), hasAttachment: bool(when, "hasAttachment"), list: str(when, "list", 200) },
        scan: num(a, "scan"),
      });
    },
  },

  // ----- triage -----
  update_threads: {
    scopes: ["organize"],
    run: async (c, a) => {
      const sel = selectorOf(a.selector);
      const list = Array.isArray(a.actions) ? a.actions : a.action !== undefined ? [a.action] : bad("Give `action`, or `actions` (a list applied in order).");
      if (!list.length || list.length > 6) bad("actions takes 1 to 6 actions.");
      const actions = list.map(triageActionOf);
      const did = actions.map(describe).join(", then ");
      const max = Math.min(SELECT_MAX, sel.limit ?? SELECT_MAX);
      const { rows } = await collect(c, sel, max);
      if (!rows.length) return { affected: 0, note: "Nothing matched." };
      const preview = await gate(c, "update_threads", { sel, actions }, rows, str(a, "confirmToken", 100));
      if (preview) return preview;
      const threadIds = rows.map((r) => r.id as Id<"threads">);
      const before = await snapshotsOf(c, threadIds);
      for (const action of actions) await applyTriage(c, action, threadIds);
      const actionIds = await c.log({ tool: "update_threads", summary: `${threadIds.length} thread${threadIds.length === 1 ? "" : "s"} ${did}`, count: threadIds.length, before });
      return {
        affected: threadIds.length,
        did,
        actionIds,
        undo: "Call undo with these actionIds to put them back.",
        ...(actions.some((x) => x.type === "spam" || x.type === "not_spam" || (x.type === "category" && x.forSender))
          ? { alsoChanged: "Sender allow/block lists were updated too; undo doesn't reverse those (use set_sender)." }
          : {}),
      };
    },
  },

  screen: {
    scopes: ["organize"],
    run: async (c, a) => {
      const threadIds = ids<"threads">(a, "threadIds", 200) ?? bad("threadIds is required (threads waiting in the Screener).");
      const approve = bool(a, "approve") ?? bad("approve is required (true lets the sender in, false blocks them).");
      const kind = str(a, "kind", 20) as (typeof KINDS)[number] | undefined;
      if (kind && !(KINDS as readonly string[]).includes(kind)) bad(`kind must be one of ${KINDS.join(", ")}.`);
      const sessionToken = await c.token();
      const before = await snapshotsOf(c, threadIds);
      const results = [];
      for (const threadId of threadIds) {
        try {
          results.push({ threadId, ...(await c.ctx.runMutation(api.mail.screen, { sessionToken, threadId, approve, kind })) });
        } catch (e) {
          results.push({ threadId, error: errorText(e) });
        }
      }
      const moved = results.reduce((n, r) => n + ("moved" in r ? r.moved : 0), 0);
      await c.log({ tool: "screen", summary: `${approve ? "approved" : "blocked"} ${results.filter((r) => "sender" in r).length} sender(s), ${moved} thread(s) moved`, count: moved, before });
      return { results };
    },
  },

  set_sender: {
    scopes: ["organize"],
    run: async (c, a) => {
      const address = need(a, "address", 254);
      const list = need(a, "list", 10) as "allow" | "block" | "none";
      if (!["allow", "block", "none"].includes(list)) bad("list must be allow, block or none.");
      await c.ctx.runMutation(api.people.setSender, { sessionToken: await c.token(), address, list });
      await c.log({ tool: "set_sender", summary: `${address} → ${list}`, count: 1 });
      return { ok: true };
    },
  },

  allow_images: {
    scopes: ["organize"],
    run: async (c, a) => {
      const sender = need(a, "sender", 254);
      await c.ctx.runMutation(api.mail.allowImages, { sessionToken: await c.token(), sender });
      return { ok: true };
    },
  },

  undo: {
    scopes: ["organize"],
    run: async (c, a) => {
      const actionIds = ids<"agentActions">(a, "actionIds", 100);
      const runId = bool(a, "wholeRun") ? c.runId : str(a, "runId", 100);
      let actions = 0;
      let threads = 0;
      if (actionIds?.length) {
        for (const actionId of actionIds) {
          const r = await c.ctx.runMutation(internal.agentData.undo, { userId: c.key.userId, keyId: c.key.keyId, actionId });
          actions += r.actions;
          threads += r.threads;
        }
      } else if (runId) {
        const r = await c.ctx.runMutation(internal.agentData.undo, { userId: c.key.userId, keyId: c.key.keyId, runId });
        actions += r.actions;
        threads += r.threads;
      } else bad("Give actionIds, or wholeRun: true to undo everything this session did.");
      return { undoneActions: actions, restoredThreads: threads };
    },
  },

  // ----- write -----
  draft: {
    scopes: ["draft"],
    run: async (c, a) => {
      const sessionToken = await c.token();
      let draftId = str(a, "draftId", 64) as Id<"drafts"> | undefined;
      const mode = (str(a, "mode", 10) ?? "new") as "new" | "reply" | "replyAll" | "forward";
      if (!["new", "reply", "replyAll", "forward"].includes(mode)) bad("mode must be new, reply, replyAll or forward.");
      let created = false;
      if (!draftId) {
        let messageId = str(a, "messageId", 64) as Id<"messages"> | undefined;
        const threadId = str(a, "threadId", 64) as Id<"threads"> | undefined;
        if (mode !== "new" && !messageId) {
          if (!threadId) bad(`${mode} needs messageId or threadId.`);
          const t = await c.ctx.runQuery(api.mail.thread, { sessionToken, threadId: threadId! });
          if (!t) bad("That thread is gone.");
          const pick = mode === "forward" ? t!.messages[t!.messages.length - 1] : ([...t!.messages].reverse().find((m) => m.direction === "in") ?? t!.messages[t!.messages.length - 1]);
          messageId = pick?.id;
        }
        draftId = await c.ctx.runMutation(api.drafts.start, { sessionToken, mode, messageId });
        created = true;
      }
      const current = await draftView(c, draftId);
      if (!current) bad("That draft is gone.");

      // Template: by name, filled with the first recipient's variables plus any given.
      let subject = str(a, "subject", 998);
      let body = str(a, "body", 400_000);
      const templateName = str(a, "template", 200);
      if (templateName) {
        const all = await c.ctx.runQuery(api.templates.list, { sessionToken });
        const tpl = all.find((t) => t.name.toLowerCase() === templateName.toLowerCase());
        if (!tpl) bad(`No template named "${templateName}". config { what: "templates" } lists them.`);
        const to0 = parseAddressList(str(a, "to") ?? current!.to)[0];
        const vars = { name: to0?.name, email: to0?.address, firstName: firstNameOf(to0?.name, to0?.address), date: new Date().toDateString(), ...(obj(a.variables) as Record<string, string>) };
        body = fillTemplate(tpl!.body, vars) + (body ? `\n\n${body}` : "");
        if (tpl!.subject && subject === undefined) subject = fillTemplate(tpl!.subject, vars);
      }
      // A reply keeps the quoted original under the agent's text unless told otherwise.
      if (body !== undefined && created && mode !== "new" && bool(a, "keepQuote") !== false) body = `${body.replace(/\s+$/, "")}${current!.body}`;
      else if (body !== undefined && created && mode === "new" && current!.body.trim() && bool(a, "keepSignature") !== false) body = `${body.replace(/\s+$/, "")}${current!.body}`;

      const patch = {
        ...(await senderIds(c, str(a, "from", 254))),
        ...(str(a, "to") !== undefined ? { to: str(a, "to") } : {}),
        ...(str(a, "cc") !== undefined ? { cc: str(a, "cc") } : {}),
        ...(str(a, "bcc") !== undefined ? { bcc: str(a, "bcc") } : {}),
        ...(subject !== undefined ? { subject } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(num(a, "followUpDays") !== undefined ? { followUpDays: num(a, "followUpDays") } : {}),
      };
      if (Object.keys(patch).length) await c.ctx.runMutation(api.drafts.save, { sessionToken, draftId, ...patch });
      const d = await draftView(c, draftId);
      await c.log({ tool: "draft", summary: `${created ? "wrote" : "edited"} a draft${d?.subject ? ` “${d.subject.slice(0, 80)}”` : ""}${d?.to ? ` to ${d.to.slice(0, 120)}` : ""}`, count: 1 });
      return { draft: d, note: c.key.scopes.includes("send") ? "Call send with this draftId to send it." : "This key can't send. The draft is waiting under Drafts in EchoMail for a person to send." };
    },
  },

  upload_target: {
    scopes: ["draft"],
    run: async (c, a) => unwrap(await c.ctx.runAction(api.files.uploadTarget, { sessionToken: await c.token(), size: num(a, "size"), contentType: str(a, "contentType", 200) })),
  },

  attach_upload: {
    scopes: ["draft"],
    run: async (c, a) => {
      const blob = obj(a.blob);
      const ref = blob.kind === "r2" ? { kind: "r2" as const, key: need(blob, "key", 300) } : { kind: "convex" as const, storageId: need(blob, "storageId", 64) as Id<"_storage"> };
      const id = await c.ctx.runAction(api.files.attachUpload, {
        sessionToken: await c.token(),
        draftId: need(a, "draftId", 64) as Id<"drafts">,
        blob: ref,
        filename: need(a, "filename", 255),
        size: num(a, "size") ?? bad("size is required."),
        contentType: str(a, "contentType", 200) ?? "application/octet-stream",
      });
      return { attachmentId: id };
    },
  },

  detach: {
    scopes: ["draft"],
    run: async (c, a) => {
      await c.ctx.runMutation(api.drafts.detach, { sessionToken: await c.token(), attachmentId: need(a, "attachmentId", 64) as Id<"attachments"> });
      return { ok: true };
    },
  },

  discard_draft: {
    scopes: ["draft"],
    run: async (c, a) => {
      await c.ctx.runMutation(api.drafts.discard, { sessionToken: await c.token(), draftId: need(a, "draftId", 64) as Id<"drafts"> });
      await c.log({ tool: "discard_draft", summary: "discarded a draft", count: 1 });
      return { ok: true };
    },
  },

  cancel_send: {
    scopes: ["draft"],
    run: async (c, a) => {
      const r = await c.ctx.runMutation(api.drafts.cancelSend, { sessionToken: await c.token(), draftId: need(a, "draftId", 64) as Id<"drafts"> });
      return unwrap(r);
    },
  },

  send: {
    scopes: ["send"],
    run: async (c, a) => {
      const draftId = need(a, "draftId", 64) as Id<"drafts">;
      const d = await draftView(c, draftId);
      const r = await sendDraft(c, draftId, num(a, "at"));
      await c.log({ tool: "send", summary: `${r.status === "sent" ? "sent" : `scheduled for ${new Date(r.sendAt!).toISOString()}`} “${(d?.subject ?? "").slice(0, 80)}” to ${(d?.to ?? "").slice(0, 120)}`, count: 1 });
      return r;
    },
  },

  mail_merge: {
    scopes: ["draft", "send"],
    run: async (c, a) => {
      const raw = a.recipients;
      if (!Array.isArray(raw) || !raw.length) bad("recipients is required: [{ to, variables? }].");
      if ((raw as unknown[]).length > MERGE_MAX) bad(`At most ${MERGE_MAX} recipients per call.`);
      const recipients = (raw as unknown[]).map((x) => {
        const r = obj(x);
        const to = need(r, "to", 320);
        if (parseAddressList(to).length !== 1) bad(`"${to}" must be exactly one address.`);
        return { to, variables: obj(r.variables) as Record<string, string> };
      });
      const sessionToken = await c.token();
      let subjectT = str(a, "subject", 998);
      let bodyT = str(a, "body", 100_000);
      const templateName = str(a, "template", 200);
      if (templateName) {
        const tpl = (await c.ctx.runQuery(api.templates.list, { sessionToken })).find((t) => t.name.toLowerCase() === templateName.toLowerCase());
        if (!tpl) bad(`No template named "${templateName}".`);
        bodyT ??= tpl!.body;
        subjectT ??= tpl!.subject ?? undefined;
      }
      if (!bodyT || !subjectT) bad("Give subject and body (or a template that has both).");
      const render = (r: (typeof recipients)[number]) => {
        const p = parseAddressList(r.to)[0];
        const vars = { name: p?.name, email: p?.address, firstName: firstNameOf(p?.name, p?.address), date: new Date().toDateString(), ...r.variables };
        return { to: r.to, subject: fillTemplate(subjectT!, vars), body: fillTemplate(bodyT!, vars) };
      };
      const fingerprint = { subjectT, bodyT, recipients, from: str(a, "from") };
      const confirmToken = str(a, "confirmToken", 100);
      const fp = await sha256Hex(JSON.stringify(["mail_merge", fingerprint]));
      if (!confirmToken || !(await c.ctx.runMutation(internal.agentData.takeConfirm, { keyId: c.key.keyId, tokenHash: await sha256Hex(confirmToken), fingerprint: fp }))) {
        if (confirmToken) bad("That confirmToken is expired, used, or for different content. Call again without it for a fresh preview.");
        const token = randomToken(18);
        await c.ctx.runMutation(internal.agentData.issueConfirm, { keyId: c.key.keyId, tokenHash: await sha256Hex(token), fingerprint: fp });
        return {
          dryRun: true,
          recipients: recipients.length,
          preview: recipients.slice(0, 3).map(render),
          sendHoldMinutes: c.key.sendHoldMinutes,
          sendsPerHour: c.key.sendsPerHour,
          confirmToken: token,
          next: "Nothing was sent. Check the preview, then call mail_merge again with the same arguments plus confirmToken.",
        };
      }
      const budget = await c.ctx.runMutation(internal.agentData.useKey, { keyId: c.key.keyId, sends: recipients.length });
      if (!budget.ok) bad(budget.error);
      const from = await senderIds(c, str(a, "from", 254));
      const results = [];
      for (const r of recipients) {
        const m = render(r);
        try {
          const draftId = await c.ctx.runMutation(api.drafts.start, { sessionToken, mode: "new" });
          const existing = await draftView(c, draftId);
          await c.ctx.runMutation(api.drafts.save, { sessionToken, draftId, ...from, to: m.to, subject: m.subject, body: `${m.body.replace(/\s+$/, "")}${existing?.body ?? ""}` });
          results.push({ to: m.to, draftId, ...(await sendDraft(c, draftId, num(a, "at"), false)) });
        } catch (e) {
          results.push({ to: m.to, error: errorText(e) });
        }
      }
      const ok = results.filter((r) => !("error" in r)).length;
      await c.log({ tool: "mail_merge", summary: `mail merge “${subjectT!.slice(0, 80)}”: ${ok} of ${recipients.length} queued`, count: ok });
      return { sent: ok, failed: recipients.length - ok, results };
    },
  },

  unsubscribe: {
    scopes: ["send"],
    run: async (c, a) => {
      const messageIds = ids<"messages">(a, "messageIds", 100) ?? bad("messageIds is required (from read_threads: messages with unsubscribe available).");
      const confirmed = bool(a, "confirmed");
      const budget = await c.ctx.runMutation(internal.agentData.useKey, { keyId: c.key.keyId, sends: messageIds.length });
      if (!budget.ok) bad(budget.error);
      const sessionToken = await c.token();
      const results = [];
      for (const messageId of messageIds) {
        try {
          const r = await c.ctx.runAction(api.mailActions.unsubscribe, { sessionToken, messageId, confirmed });
          if (!r.ok) results.push({ messageId, error: r.error });
          else if (r.how === "open") results.push({ messageId, how: "open", url: r.url, note: "This list only unsubscribes on its web page. Tell the person or open it." });
          else if (r.how === "confirm") results.push({ messageId, how: "needs_confirm", to: r.to, note: "The unsubscribe address is on a different domain. Call again with confirmed: true if that's expected." });
          else if (r.how === "email") results.push({ messageId, how: "email", sentTo: r.to, note: "Sent an unsubscribe email from your address. These aren't kept in Sent." });
          else results.push({ messageId, how: "one-click", note: "The list accepted the one-click unsubscribe." });
        } catch (e) {
          results.push({ messageId, error: errorText(e) });
        }
      }
      const done = results.filter((r) => "how" in r && (r.how === "one-click" || r.how === "email")).length;
      await c.log({ tool: "unsubscribe", summary: `unsubscribed from ${done} list(s)`, count: done });
      return { results };
    },
  },

  respond_invite: {
    scopes: ["send"],
    run: async (c, a) => {
      const messageId = need(a, "messageId", 64) as Id<"messages">;
      const answer = need(a, "answer", 10).toUpperCase() as "ACCEPTED" | "TENTATIVE" | "DECLINED";
      if (!["ACCEPTED", "TENTATIVE", "DECLINED"].includes(answer)) bad("answer must be accepted, tentative or declined.");
      const budget = await c.ctx.runMutation(internal.agentData.useKey, { keyId: c.key.keyId, sends: 1 });
      if (!budget.ok) bad(budget.error);
      const r = await c.ctx.runAction(api.mailActions.respondInvite, { sessionToken: await c.token(), messageId, answer, confirmed: bool(a, "confirmed") });
      if (!r.ok && "needsConfirm" in r) return { needsConfirm: true, organizer: r.organizer, note: "The organizer is on a different domain than the sender. Call again with confirmed: true if that's expected." };
      const done = unwrap(r);
      await c.log({ tool: "respond_invite", summary: `answered an invitation: ${answer.toLowerCase()}`, count: 1 });
      return { ok: true, answer: answer.toLowerCase(), event: done.summary, sentTo: done.organizer, note: "Your answer was emailed to the organizer with a calendar reply attached. RSVPs aren't kept in Sent." };
    },
  },

  // ----- configure -----
  rules: {
    scopes: ["configure"],
    run: async (c, a) => {
      const op = need(a, "op", 10);
      const sessionToken = await c.token();
      if (op === "remove") {
        await c.ctx.runMutation(api.rules.remove, { sessionToken, id: need(a, "id", 64) as Id<"rules"> });
        await c.log({ tool: "rules", summary: "removed a rule", count: 1 });
        return { ok: true };
      }
      if (op !== "save") bad("op must be save or remove. (Use config to list rules and test_rule to try one.)");
      const when = obj(a.when);
      const then = obj(a.then);
      const forwardTo = str(then, "forwardTo", 254);
      if (forwardTo) requireScope(c.key, "send");
      const moveTo = str(then, "moveTo", 10) as "archive" | "aside" | "later" | "trash" | "spam" | undefined;
      const kind = str(then, "kind", 20) as (typeof KINDS)[number] | undefined;
      const id = await c.ctx.runMutation(api.rules.save, {
        sessionToken,
        id: str(a, "id", 64) as Id<"rules"> | undefined,
        name: need(a, "name", 120),
        enabled: bool(a, "enabled") ?? true,
        when: { from: str(when, "from", 200), to: str(when, "to", 200), subject: str(when, "subject", 200), hasAttachment: bool(when, "hasAttachment"), list: str(when, "list", 200) },
        then: { label: str(then, "label", 40), moveTo, markRead: bool(then, "markRead"), star: bool(then, "star"), kind, forwardTo },
      });
      await c.log({ tool: "rules", summary: `saved rule “${need(a, "name", 120)}”`, count: 1 });
      return { ok: true, id, note: "Rules run on new mail. To apply it to existing mail, use test_rule to find threads and update_threads to change them." };
    },
  },

  aliases: {
    scopes: ["configure"],
    run: async (c, a) => {
      const op = need(a, "op", 10);
      const sessionToken = await c.token();
      const forwardTo = ids<"forwardDestinations">(a, "forwardTo", 10);
      if (forwardTo?.length) requireScope(c.key, "send");
      const toKind = str(a, "toKind", 20) as (typeof KINDS)[number] | undefined;
      if (op === "create") {
        const domainId = str(a, "domainId", 64) as Id<"domains"> | undefined;
        const r = await c.ctx.runMutation(api.aliases.create, {
          sessionToken,
          domainId,
          local: str(a, "local", 64),
          label: need(a, "label", 120),
          note: str(a, "note", 500),
          toKind,
          forwardTo,
        });
        await c.log({ tool: "aliases", summary: `created alias for “${need(a, "label", 120)}”`, count: 1 });
        return r;
      }
      const id = need(a, "id", 64) as Id<"aliases">;
      if (op === "update") {
        await c.ctx.runMutation(api.aliases.update, { sessionToken, id, label: str(a, "label", 120), note: str(a, "note", 500), on: bool(a, "on"), toKind, forwardTo });
        await c.log({ tool: "aliases", summary: `updated an alias${bool(a, "on") === false ? " (turned off)" : ""}`, count: 1 });
        return { ok: true };
      }
      if (op === "remove") {
        await c.ctx.runMutation(api.aliases.remove, { sessionToken, id });
        await c.log({ tool: "aliases", summary: "deleted an alias", count: 1 });
        return { ok: true };
      }
      return bad("op must be create, update or remove.");
    },
  },

  sender_inboxes: {
    scopes: ["configure"],
    run: async (c, a) => {
      const op = need(a, "op", 10);
      const sessionToken = await c.token();
      const matchRaw = a.match;
      const match = Array.isArray(matchRaw)
        ? matchRaw.map((m) => {
            const o = obj(m);
            const value = need(o, "value", 254).toLowerCase();
            return { kind: (value.includes("@") ? "address" : "domain") as "address" | "domain", value };
          })
        : undefined;
      if (op === "create") {
        if (!match?.length) bad("match is required: [{ value: 'ann@x.com' }] or [{ value: 'x.com' }].");
        const id = await c.ctx.runMutation(api.senderInboxes.create, {
          sessionToken,
          name: need(a, "name", 80),
          match: match!,
          keepInInbox: bool(a, "keepInInbox") ?? false,
          includeReplies: bool(a, "includeReplies") ?? true,
        });
        await c.log({ tool: "sender_inboxes", summary: `created sender inbox “${need(a, "name", 80)}”`, count: 1 });
        return { ok: true, id };
      }
      const id = need(a, "id", 64) as Id<"senderInboxes">;
      if (op === "update") {
        await c.ctx.runMutation(api.senderInboxes.update, { sessionToken, id, name: str(a, "name", 80), match, keepInInbox: bool(a, "keepInInbox"), includeReplies: bool(a, "includeReplies") });
        return { ok: true };
      }
      if (op === "remove") {
        await c.ctx.runMutation(api.senderInboxes.remove, { sessionToken, id });
        await c.log({ tool: "sender_inboxes", summary: "removed a sender inbox", count: 1 });
        return { ok: true };
      }
      return bad("op must be create, update or remove.");
    },
  },

  templates: {
    scopes: ["configure"],
    run: async (c, a) => {
      const op = need(a, "op", 10);
      const sessionToken = await c.token();
      if (op === "remove") {
        await c.ctx.runMutation(api.templates.remove, { sessionToken, id: need(a, "id", 64) as Id<"templates"> });
        return { ok: true };
      }
      if (op !== "save") bad("op must be save or remove.");
      const kind = (str(a, "kind", 10) ?? "template") as "template" | "snippet";
      const id = await c.ctx.runMutation(api.templates.save, { sessionToken, id: str(a, "id", 64) as Id<"templates"> | undefined, kind, name: need(a, "name", 120), subject: str(a, "subject", 998), body: need(a, "body", 100_000) });
      await c.log({ tool: "templates", summary: `saved ${kind} “${need(a, "name", 120)}”`, count: 1 });
      return { ok: true, id };
    },
  },

  splits: {
    scopes: ["configure"],
    run: async (c, a) => {
      const op = need(a, "op", 10);
      const sessionToken = await c.token();
      if (op === "create") return { ok: true, id: await c.ctx.runMutation(api.splits.create, { sessionToken, name: need(a, "name", 60), query: need(a, "query", 500) }) };
      if (op === "remove") {
        await c.ctx.runMutation(api.splits.remove, { sessionToken, id: need(a, "id", 64) as Id<"splits"> });
        return { ok: true };
      }
      return bad("op must be create or remove.");
    },
  },

  // ----- destroy -----
  delete_forever: {
    scopes: ["destroy"],
    run: async (c, a) => {
      const sel = selectorOf(a.selector);
      const { rows } = await collect(c, { ...sel, box: sel.threadIds ? sel.box : "trash" }, Math.min(SELECT_MAX, sel.limit ?? SELECT_MAX));
      const inTrash = rows.filter((r) => r.folder === "trash");
      if (inTrash.length < rows.length) bad(`${rows.length - inTrash.length} of these threads aren't in the trash. Move them there first (update_threads with type "trash").`);
      if (!inTrash.length) return { deleted: 0, note: "Nothing matched in the trash." };
      const preview = await gate(c, "delete_forever", sel, inTrash, str(a, "confirmToken", 100), true);
      if (preview) return { ...preview, warning: "Delete forever can't be undone." };
      const sessionToken = await c.token();
      let deleted = 0;
      for (let i = 0; i < inTrash.length; i += 50) deleted += await c.ctx.runMutation(api.mail.deleteForever, { sessionToken, threadIds: inTrash.slice(i, i + 50).map((r) => r.id as Id<"threads">) });
      await c.log({ tool: "delete_forever", summary: `deleted ${deleted} thread(s) forever`, count: deleted });
      return { deleted };
    },
  },
};

export const OP_NAMES = Object.keys(OPS);

/** The one function the MCP server calls. Never throws: answers `{ ok, data }` or `{ ok: false, error }`. */
export const call = action({
  args: { agentKey: v.string(), op: v.string(), args: v.optional(v.any()), runId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> => {
    if (!/^emk_[A-Za-z0-9_-]{20,100}$/.test(a.agentKey)) return { ok: false, error: "That doesn't look like an EchoMail agent key (emk_…)." };
    const resolved = await ctx.runQuery(internal.agentData.resolveKey, { keyHash: await sha256Hex(a.agentKey) });
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const { ok: _ok, ...key } = resolved;
    const op = OPS[a.op];
    if (!op) return { ok: false, error: `Unknown op "${a.op}".` };
    const used = await ctx.runMutation(internal.agentData.useKey, { keyId: key.keyId });
    if (!used.ok) return { ok: false, error: used.error };

    let session: { id: Id<"sessions">; token: string } | null = null;
    const runId = a.runId?.slice(0, 100);
    const c: Call = {
      ctx,
      key,
      runId,
      token: async () => {
        if (!session) {
          const token = randomToken(32);
          const id = await ctx.runMutation(internal.agentData.openSession, { userId: key.userId, keyId: key.keyId, keyName: key.name, tokenHash: await sha256Hex(token) });
          session = { id, token };
        }
        return session.token;
      },
      log: async (o) => {
        const parts = o.before && o.before.length > LOG_CHUNK ? Math.ceil(o.before.length / LOG_CHUNK) : 1;
        const out: Id<"agentActions">[] = [];
        for (let i = 0; i < parts; i++) {
          out.push(
            await ctx.runMutation(internal.agentData.logAction, {
              userId: key.userId,
              keyId: key.keyId,
              keyName: key.name,
              runId,
              tool: o.tool,
              summary: parts > 1 ? `${o.summary} (part ${i + 1} of ${parts})` : o.summary,
              count: parts > 1 ? Math.min(LOG_CHUNK, o.count - i * LOG_CHUNK) : o.count,
              before: o.before?.slice(i * LOG_CHUNK, (i + 1) * LOG_CHUNK),
            }),
          );
        }
        return out;
      },
    };
    try {
      requireScope(key, ...op.scopes);
      return { ok: true, data: await op.run(c, obj(a.args)) };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    } finally {
      const s = session as { id: Id<"sessions">; token: string } | null;
      if (s) await ctx.runMutation(internal.agentData.closeSession, { sessionId: s.id });
    }
  },
});
