// Backend benchmark on the local Convex backend: the 0.3.x message layout (body and search text inline) against
// the split layout, on the same deployment and the same data.
// Run: pnpm bench convex   (needs the local backend; see scripts/bench/run.mjs)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { encrypt, type Keyring } from "../../convex/lib/crypto";
import { hashSecret } from "../../convex/lib/password";

const URL_ = process.env.CONVEX_TEST_URL;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && KEY ? describe : describe.skip;
const OUT = join(import.meta.dirname, "results");

const env = { ...process.env, CONVEX_AGENT_MODE: "anonymous" };
const convexRun = (fn: string, args: unknown) =>
  JSON.parse(execFileSync("pnpm", ["exec", "convex", "run", fn, JSON.stringify(args)], { env, encoding: "utf8" }).trim() || "null");

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** Median time of `fn`; `before` runs untimed first each round (used to invalidate Convex's query cache). */
async function time<T>(n: number, fn: () => Promise<T>, before?: () => Promise<unknown>): Promise<{ ms: number; last: T }> {
  const xs: number[] = [];
  let last!: T;
  await fn(); // warm
  for (let i = 0; i < n; i++) {
    if (before) await before();
    const t = performance.now();
    last = await fn();
    xs.push(performance.now() - t);
    // The old layout rewrites ~800 KB per toggle: pause so the backend's 4 MiB/s write cap isn't what we measure.
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ms: Math.round(median(xs) * 10) / 10, last };
}
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));

run("backend: 0.3.x layout vs split layout", () => {
  const client = new ConvexHttpClient(URL_!);
  const tag = `bench${randomBytes(3).toString("hex")}`;
  const results: Record<string, unknown> = { at: new Date().toISOString() };

  it("measures", { timeout: 600_000 }, async () => {
    const ring: Keyring = { current: 1, keys: { "1": KEY! } };
    const username = `bench-${tag}`;
    const password = `${tag}-pw-${randomBytes(4).toString("hex")}`;
    convexRun("users:createUser", {
      username,
      passwordHash: await hashSecret(password),
      recoveryHashes: [],
      connection: {
        kind: "apiKey",
        credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "bench", "not", "real"].join("_") }), ring),
        webhookId: `wh_${username}`,
        routeId: `route-${username}`,
        webhookSecret: await encrypt(JSON.stringify(`whsec_${randomBytes(24).toString("base64")}`), ring),
      },
    });
    const signIn = await client.action(api.account.signIn, { username, password, device: "bench" });
    if (!signIn.ok || !("sessionToken" in signIn)) throw new Error(`sign in failed: ${JSON.stringify(signIn)}`);
    const sessionToken = signIn.sessionToken;
    await client.mutation(api.settings.update, { sessionToken, onboarded: true }); // the app benchmark skips the lesson
    const me = await client.query(api.sessions.me, { sessionToken });
    const userId = me!.userId as Id<"users">;

    // One newsletter-style thread of 10 messages × 80 KB HTML in each layout.
    const [legacyThread] = convexRun("benchSeed:seed", { userId, threads: 1, perThread: 10, htmlBytes: 80_000, legacy: true, tag: `${tag}L` }) as Id<"threads">[];
    const [splitThread] = convexRun("benchSeed:seed", { userId, threads: 1, perThread: 10, htmlBytes: 80_000, legacy: false, tag: `${tag}S` }) as Id<"threads">[];

    // 1. Opening a thread: what the reading pane downloads.
    let f = false;
    const touch = (threadId: Id<"threads">) => () => client.mutation(api.mail.star, { sessionToken, threadIds: [threadId], starred: (f = !f) });
    const oldOpen = await time(15, () => client.query(api.mail.thread, { sessionToken, threadId: legacyThread }), touch(legacyThread));
    const newOpen = await time(15, () => client.query(api.mail.threadMeta, { sessionToken, threadId: splitThread }), touch(splitThread));
    const lastId = newOpen.last!.messages.at(-1)!.id;
    const newBody = await time(15, () => client.query(api.mail.body, { sessionToken, messageId: lastId }));
    results.open = {
      before: { bytes: bytes(oldOpen.last), ms: oldOpen.ms, note: "mail.thread after a change, 10 msgs × 80 KB: re-run and re-sent on every read/star/move" },
      after: { bytes: bytes(newOpen.last), ms: newOpen.ms, bodyBytes: bytes(newBody.last), bodyMs: newBody.ms, note: "mail.threadMeta (re-sent on changes) + mail.body per open message (never changes, cached)" },
    };

    // 2. Mark read / unread: the write that follows every open.
    let flip = false;
    const oldRead = await time(15, () => client.mutation(api.mail.setUnread, { sessionToken, threadIds: [legacyThread], unread: (flip = !flip) }));
    const newRead = await time(15, () => client.mutation(api.mail.setUnread, { sessionToken, threadIds: [splitThread], unread: (flip = !flip) }));
    // And what the open pane is sent again after it.
    results.markRead = {
      before: { ms: oldRead.ms, resentBytes: bytes(await client.query(api.mail.thread, { sessionToken, threadId: legacyThread })) },
      after: { ms: newRead.ms, resentBytes: bytes(await client.query(api.mail.threadMeta, { sessionToken, threadId: splitThread })) },
    };

    // 3. Archive and back.
    let toArchive = true;
    const move = (threadId: Id<"threads">) => () => client.mutation(api.mail.move, { sessionToken, threadIds: [threadId], folder: (toArchive = !toArchive) ? "archive" : "inbox" });
    const oldMove = await time(15, move(legacyThread));
    const newMove = await time(15, move(splitThread));
    results.archive = { before: { ms: oldMove.ms }, after: { ms: newMove.ms } };

    // 4. Sidebar counts for a big inbox: 3,000 threads, half unread.
    // BENCH_THREADS=50000 seeds a heavy account (the app benchmark signs in as this user).
    const seedChunks = Math.max(1, Math.ceil(Number(process.env.BENCH_THREADS ?? 3000) / 200));
    for (let i = 0; i < seedChunks; i++) convexRun("benchSeed:seed", { userId, threads: 200, perThread: 1, htmlBytes: 2_000, legacy: false, tag: `${tag}C${i}` });
    convexRun("benchSeed:counters", { userId, mode: "drop" });
    const anyInbox = (await client.query(api.mail.listThreads, { sessionToken, box: "inbox", paginationOpts: { numItems: 1, cursor: null } })).page[0].id;
    let u = false;
    const bump = () => client.mutation(api.mail.setUnread, { sessionToken, threadIds: [anyInbox], unread: (u = !u) });
    const scan = await time(15, () => client.query(api.mail.counts, { sessionToken }), bump);
    convexRun("benchSeed:counters", { userId, mode: "rebuild" });
    const counted = await time(15, () => client.query(api.mail.counts, { sessionToken }), bump);
    expect(Math.abs(counted.last!.inbox - scan.last!.inbox)).toBeLessThanOrEqual(1);
    results.counts = { before: { ms: scan.ms, docsRead: "≈5,000 + 5×999 + 500 + drafts" }, after: { ms: counted.ms, docsRead: 1 }, inboxUnread: counted.last!.inbox };

    // 5. Search across both layouts.
    const search = await time(15, () => client.query(api.mail.search, { sessionToken, q: "quick brown fox" }));
    results.search = { ms: search.ms, results: search.last.results.length };

    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "convex.json"), JSON.stringify(results, null, 2));
    // The app benchmark signs in as this user (3,000+ threads). Never committed.
    writeFileSync(join(OUT, ".session.json"), JSON.stringify({ sessionToken, username }), { mode: 0o600 });
    console.table({
      "open thread (bytes)": { before: (results.open as any).before.bytes, after: (results.open as any).after.bytes },
      "open thread (ms)": { before: oldOpen.ms, after: newOpen.ms },
      "mark read (ms)": { before: oldRead.ms, after: newRead.ms },
      "re-sent after mark read (bytes)": { before: (results.markRead as any).before.resentBytes, after: (results.markRead as any).after.resentBytes },
      "archive (ms)": { before: oldMove.ms, after: newMove.ms },
      "sidebar counts, 3k threads (ms)": { before: scan.ms, after: counted.ms },
    });
  });
});
