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

