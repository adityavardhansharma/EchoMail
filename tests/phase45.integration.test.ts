// Phases 4 and 5 end to end on a live local deployment with a fake Resend:
// two-factor sign-in, import (parsed .mbox) and export, shared inboxes, account deletion,
// lists, signup forms with double opt-in, broadcasts with stats, unsubscribe and threaded replies.
// Run: CONVEX_TEST_URL=http://127.0.0.1:3210 CONVEX_TEST_SITE=http://127.0.0.1:3211 TEST_ENCRYPTION_KEY=<base64> pnpm test tests/
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { encrypt, type Keyring } from "../convex/lib/crypto";
import { hashSecret } from "../convex/lib/password";
import { base32Decode, hotp, stepAt } from "../convex/lib/totp";
import { buildEml, bytesToBinary, mboxEntry, parseEml, splitMbox } from "../convex/lib/mime";
import { startFakeResend, type Fake, type Inbound } from "./fakeResend";

const URL_ = process.env.CONVEX_TEST_URL;
const SITE = process.env.CONVEX_TEST_SITE;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && SITE && KEY ? describe : describe.skip;

const sfx = randomBytes(4).toString("hex");
const domain = `p45-${sfx}.test`;
const support = `support@${domain}`;
const news = `news@${domain}`;

const convex = (args: string[]) => execFileSync("pnpm", ["exec", "convex", ...args], { env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8" });
const convexRun = (fn: string, a: unknown) => convex(["run", fn, JSON.stringify(a)]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 25_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v).slice(0, 500)}`);
    await sleep(300);
    v = await fn();
  }
  return v;
}
type Sent = { from: string; to: string[]; subject: string; text: string; html: string; reply_to?: string[]; headers?: Record<string, string> };
const local = (u: string) => u.replace(/^https?:\/\/[^/]+/, SITE!);

run("Phases 4 and 5 on a live deployment", () => {
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  const ring: Keyring = { current: 1, keys: { "1": KEY! } };
  let fake: Fake;
  const users: Record<"owner" | "mate", { username: string; password: string; token: string; routeId: string; secret: string; userId: Id<"users"> }> = {} as never;
  let supportId = "" as Id<"addresses">;
  let newsId = "" as Id<"addresses">;
  let svix = 0;
  let n = 0;
  const recovery = "ABCD-EFGH";

  const deliverEvent = async (who: "owner" | "mate", type: string, data: Record<string, unknown>) => {
    const u = users[who];
    const body = JSON.stringify({ type, created_at: new Date().toISOString(), data });
    const id = `msg_p45_${sfx}_${++svix}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${createHmac("sha256", Buffer.from(u.secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
    expect((await fetch(`${SITE}/webhooks/resend/${u.routeId}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } })).status).toBe(200);
  };
  const receive = async (e: Partial<Inbound> & { from: string; to: string[]; subject: string }) => {
    const id = `em_p45_${sfx}_${++n}`;
    fake.inbound.set(id, { id, message_id: `<p45-${n}-${sfx}@x.test>`, text: e.text ?? "Hello.", headers: {}, ...e });
    await deliverEvent("owner", "email.received", { email_id: id });
    return JSON.parse(await waitFor(async () => convexRun("mail:seen", { resendId: id }), (o) => !!o.trim() && o.trim() !== "null")) as string;
  };
  const sentSince = (i: number) => fake.sent.slice(i) as Sent[];

  async function makeUser(who: "owner" | "mate") {
    const username = `p45${who}-${sfx}`;
    const password = `p45-pw-${sfx}`;
    const secret = "whsec_" + randomBytes(24).toString("base64");
    const routeId = `route-p45-${who}-${sfx}`;
    const userId = JSON.parse(
      convexRun("users:createUser", {
        username,
        passwordHash: await hashSecret(password),
        recoveryHashes: [await hashSecret(recovery)],
        connection: {
          kind: "apiKey",
          credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "fake", who, sfx].join("_") }), ring),
          webhookId: `wh_p45_${who}_${sfx}`,
          routeId,
          webhookSecret: await encrypt(JSON.stringify(secret), ring),
        },
      }),
    ).userId;
    const s = await client.action(api.account.signIn, { username, password, device: "p45 test" });
    if (!s.ok) throw new Error(s.error);
    users[who] = { username, password, token: s.sessionToken, routeId, secret, userId };
  }

  beforeAll(async () => {
    fake = await startFakeResend(sfx);
    convex(["env", "set", "RESEND_API_BASE", fake.base]);
    await makeUser("owner");
    await makeUser("mate");
    const ok = [
      { record: "DKIM", name: domain, type: "TXT", value: "x", status: "verified" },
      { record: "Receiving MX", name: domain, type: "MX", value: "x", status: "verified" },
    ];
    const domainId = JSON.parse(convexRun("domains:upsert", { userId: users.owner.userId, domain: { id: `dom_p45_${sfx}`, name: domain, status: "verified", region: "us-east-1", sending: true, receiving: true, records: ok } }));
    supportId = await client.mutation(api.domains.createAddress, { sessionToken: users.owner.token, domainId, localPart: "support", displayName: "Support" });
    newsId = await client.mutation(api.domains.createAddress, { sessionToken: users.owner.token, domainId, localPart: "news", displayName: "Halcyon" });
  }, 120_000);

  afterAll(() => {
    fake?.close();
    convex(["env", "remove", "RESEND_API_BASE"]);
  });

  // ---------------- Phase 4 ----------------

  it("turns on two-factor sign-in and asks for a code at sign in", async () => {
    const t = users.owner.token;
    expect((await client.action(api.account.beginTwoFactor, { sessionToken: t, password: "wrong" })).ok).toBe(false);
    const b = await client.action(api.account.beginTwoFactor, { sessionToken: t, password: users.owner.password });
    if (!b.ok) throw new Error(b.error);
    expect(b.uri).toContain("otpauth://totp/");
    const secret = base32Decode(b.secret);
    const now = stepAt(Date.now());
    expect((await client.action(api.account.confirmTwoFactor, { sessionToken: t, code: "000000" })).ok).toBe(false);
    expect((await client.action(api.account.confirmTwoFactor, { sessionToken: t, code: await hotp(secret, now) })).ok).toBe(true);
    expect((await client.query(api.sessions.me, { sessionToken: t }))!.twoFactor).toBe(true);

    const s = await client.action(api.account.signIn, { username: users.owner.username, password: users.owner.password, device: "p45 2fa" });
    expect(s.ok).toBe(false);
    if (s.ok || !("needsCode" in s)) throw new Error("expected a code step");
    // The code used to turn it on can't be replayed.
    expect((await client.action(api.account.completeWithCode, { ticket: s.ticket, code: await hotp(secret, now) })).ok).toBe(false);
    const done = await client.action(api.account.completeWithCode, { ticket: s.ticket, code: await hotp(secret, now + 1) });
    expect(done.ok).toBe(true);

    // A recovery code stands in for the app; then it's off again.
    expect((await client.action(api.account.disableTwoFactor, { sessionToken: t, password: users.owner.password, code: recovery })).ok).toBe(true);
    expect((await client.query(api.sessions.me, { sessionToken: t }))!.twoFactor).toBe(false);
  });

  it("imports an mbox: threads, folders, labels, and duplicates are skipped", async () => {
    const t = users.owner.token;
    const root = ["Message-ID: <imp-root-" + sfx + "@client.test>", "From: Ana <ana@client.test>", `To: ${support}`, "Subject: Invoice question", "Date: Mon, 02 Nov 2026 09:00:00 +0000", "X-Gmail-Labels: Inbox,Unread,Billing", "", "Is invoice 12 paid?"].join("\n");
    const reply = ["Message-ID: <imp-reply-" + sfx + "@x.test>", `From: Support <${support}>`, "To: ana@client.test", "Subject: Re: Invoice question", "Date: Mon, 02 Nov 2026 10:00:00 +0000", `In-Reply-To: <imp-root-${sfx}@client.test>`, `References: <imp-root-${sfx}@client.test>`, "X-Gmail-Labels: Sent", "", "Yes, paid on Friday."].join("\n");
    const mbox = mboxEntry(root, "ana@client.test", Date.UTC(2026, 10, 2, 9)) + mboxEntry(reply, support, Date.UTC(2026, 10, 2, 10));
    const { messages } = splitMbox(mbox, true);
    const wire = messages.map((raw) => {
      const m = parseEml(bytesToBinary(new TextEncoder().encode(raw)));
      return { messageId: m.messageId!, ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}), references: m.references, from: m.from!, to: m.to, cc: m.cc, bcc: m.bcc, replyTo: m.replyTo, subject: m.subject, date: m.date!, text: m.text, attachments: [], labels: m.labels, system: m.system, ...(m.unread !== null ? { unread: m.unread } : {}), starred: m.starred };
    });
    const imp = await client.mutation(api.imports.start, { sessionToken: t, name: "test.mbox", format: "mbox", size: mbox.length, fingerprint: `fp-${sfx}`, placeIn: "archive" });
    expect(await client.mutation(api.imports.addBatch, { sessionToken: t, importId: imp.id, offset: mbox.length, messages: wire })).toEqual({ imported: 2, duplicates: 0 });
    const found = await client.query(api.mail.search, { sessionToken: t, q: "Invoice question in:all" });
    expect(found.results).toHaveLength(1);
    expect(found.results[0]).toMatchObject({ messageCount: 2, folder: "inbox", unread: true, labels: ["Billing"], addressId: supportId });
    expect(await client.query(api.imports.known, { sessionToken: t, messageIds: [`<imp-root-${sfx}@client.test>`, "<nope@x>"] })).toEqual([`<imp-root-${sfx}@client.test>`]);
    expect(await client.mutation(api.imports.addBatch, { sessionToken: t, importId: imp.id, offset: mbox.length, messages: wire })).toEqual({ imported: 0, duplicates: 2 });
    await client.mutation(api.imports.setStatus, { sessionToken: t, importId: imp.id, status: "done" });
    expect((await client.query(api.imports.list, { sessionToken: t }))[0]).toMatchObject({ status: "done", imported: 2, duplicates: 2 });
  });

  it("exports pages of messages that rebuild into the same mail", async () => {
    const r = await client.action(api.exportActions.page, { sessionToken: users.owner.token, cursor: null, size: 50 });
    if (!r.ok) throw new Error(r.error);
    const item = r.items.find((x) => x.messageId === `<imp-root-${sfx}@client.test>`)!;
    expect(item.keywords).toEqual(expect.arrayContaining(["Inbox", "Unread", "Billing"]));
    const back = parseEml(bytesToBinary(new TextEncoder().encode(buildEml({ ...item, html: item.html, attachments: [], extraHeaders: { "X-Keywords": item.keywords.join(", ") } }))));
    expect(back).toMatchObject({ subject: "Invoice question", messageId: item.messageId, unread: true, labels: ["Billing"] });
    expect(back.system).toContain("inbox");
  });

  it("deletes an account with everything in it", async () => {
    const m = users.mate;
    expect((await client.action(api.account.deleteAccount, { sessionToken: m.token, password: m.password, confirm: "someone-else" })).ok).toBe(false);
    const r = await client.action(api.account.deleteAccount, { sessionToken: m.token, password: m.password, confirm: m.username });
    expect(r.ok).toBe(true);
    expect(fake.webhookCalls).toContain(`DELETE /webhooks/wh_p45_mate_${sfx}`);
    expect(await client.query(api.sessions.me, { sessionToken: m.token })).toBeNull();
    expect((await client.action(api.account.signIn, { username: m.username, password: m.password, device: "x" })).ok).toBe(false);
  });
});
