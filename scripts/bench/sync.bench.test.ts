// What a burst of new mail costs a connected client, and how long it takes to land.
//
// Two clients watch the same account while 100 messages arrive:
//   old: the subscriptions the app held before delta sync (the inbox page, counts, latest inbound for
//        notifications, sender inboxes, aliases): each re-runs and is re-sent whole on every change.
//   new: the thread store's change feed (sync.changes after the last number) plus counts.
// And two ingest paths: one write per message (as before) and the batched inbound queue.
// Bytes are the JSON size of each update a subscription delivers (what the client parses; the wire adds framing).
// Run: pnpm bench sync   (needs the local backend with ECHOMAIL_BENCH=1; see scripts/bench/run.mjs)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import { describe, it } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { encrypt, type Keyring } from "../../convex/lib/crypto";
import { hashSecret } from "../../convex/lib/password";

const URL_ = process.env.CONVEX_TEST_URL;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && KEY ? describe : describe.skip;
const OUT = join(import.meta.dirname, "results");
const BURST = 100;

const env = { ...process.env, CONVEX_AGENT_MODE: "anonymous" };
const convexRun = (fn: string, args: unknown) =>
  JSON.parse(execFileSync("pnpm", ["exec", "convex", "run", fn, JSON.stringify(args)], { env, encoding: "utf8" }).trim() || "null");
const size = (x: unknown) => Buffer.byteLength(JSON.stringify(x ?? null));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Meter = { bytes: number; updates: number };

run("sync: a burst of new mail", () => {
  it("measures", { timeout: 900_000 }, async () => {
    const http = new ConvexHttpClient(URL_!);
    const tag = `sync${randomBytes(3).toString("hex")}`;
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
    const signIn = await http.action(api.account.signIn, { username, password, device: "bench" });
    if (!signIn.ok || !("sessionToken" in signIn)) throw new Error(`sign in failed: ${JSON.stringify(signIn)}`);
    const sessionToken = signIn.sessionToken;
    const me = await http.query(api.sessions.me, { sessionToken });
    const userId = me!.userId as Id<"users">;
    // An inbox with history: 500 threads.
    convexRun("benchSeed:seed", { userId, threads: 500, perThread: 1, htmlBytes: 4000, legacy: false, tag: `${tag}H` });

    const results: Record<string, unknown> = { at: new Date().toISOString(), burst: BURST };

    for (const batched of [false, true]) {
      const before = (await http.query(api.mail.counts, { sessionToken }))!.inbox;
      const head = (await http.query(api.sync.changes, { sessionToken, after: 0 }))!;
      // The feed is followed the way the app does: each answer moves `after`.
      let after = head.head;
      while (true) {
        const c = (await http.query(api.sync.changes, { sessionToken, after }))!;
        if (!c.changes.length) break;
        after = c.head;
      }

      const oldClient = new ConvexClient(URL_!);
      const newClient = new ConvexClient(URL_!);
      const meters: Record<"old" | "new", Meter> = { old: { bytes: 0, updates: 0 }, new: { bytes: 0, updates: 0 } };
      const count = (m: Meter) => (v: unknown) => {
        m.bytes += size(v);
        m.updates++;
      };
      const unsubs: (() => void)[] = [];
      const o = count(meters.old);
      unsubs.push(oldClient.onUpdate(api.mail.listThreads, { sessionToken, box: "inbox", paginationOpts: { numItems: 60, cursor: null } }, o));
      unsubs.push(oldClient.onUpdate(api.mail.counts, { sessionToken }, o));
      unsubs.push(oldClient.onUpdate(api.mail.latestInbound, { sessionToken }, o));
      unsubs.push(oldClient.onUpdate(api.senderInboxes.list, { sessionToken }, o));
      unsubs.push(oldClient.onUpdate(api.aliases.list, { sessionToken }, o));
      const n = count(meters.new);
      unsubs.push(newClient.onUpdate(api.mail.counts, { sessionToken }, n));
      let feedUnsub: () => void = () => {};
      const follow = (from: number) => {
        feedUnsub();
        feedUnsub = newClient.onUpdate(api.sync.changes, { sessionToken, after: from }, (v) => {
          n(v);
          if (v && v.head > from) follow(v.head);
        });
      };
      follow(after);
      await sleep(1500);
      // The initial results aren't the burst's cost. Reset in place: the subscriptions hold these objects.
      for (const m of Object.values(meters)) Object.assign(m, { bytes: 0, updates: 0 });

      const t0 = performance.now();
      convexRun("benchSeed:burst", { userId, n: BURST, tag: `${tag}${batched ? "B" : "U"}`, batched });
      let landedMs = NaN;
      for (let i = 0; i < 600; i++) {
        // Every burst message is a new unread inbox thread: done when the count has grown by all of them.
        const c = (await http.query(api.mail.counts, { sessionToken }))!;
        if (c.inbox - before >= BURST) {
          landedMs = Math.round(performance.now() - t0);
          break;
        }
        await sleep(100);
      }
      await sleep(2000); // let the last updates arrive
      feedUnsub();
      for (const u of unsubs) u();
      await oldClient.close();
      await newClient.close();
      results[batched ? "batchedIngest" : "oneWriteEach"] = {
        landedMs,
        old: { kb: Math.round(meters.old.bytes / 102.4) / 10, updates: meters.old.updates, bytesPerEmail: Math.round(meters.old.bytes / BURST) },
        new: { kb: Math.round(meters.new.bytes / 102.4) / 10, updates: meters.new.updates, bytesPerEmail: Math.round(meters.new.bytes / BURST) },
      };
    }

    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `sync${process.env.BENCH_TAG ? `.${process.env.BENCH_TAG}` : ""}.json`), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  });
});
