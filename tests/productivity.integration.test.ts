// Phase 2 end to end on a live local deployment with a fake Resend:
// rules, spam and blocking, the Screener, snooze, undo send and send later, follow-ups,
// reply later, unsubscribe, calendar invites, sender inboxes, contacts, templates and labels.
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { encrypt, type Keyring } from "../convex/lib/crypto";
import { hashSecret } from "../convex/lib/password";
import { startFakeResend, type Fake, type Inbound } from "./fakeResend";

const URL_ = process.env.CONVEX_TEST_URL;
const SITE = process.env.CONVEX_TEST_SITE;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && SITE && KEY ? describe : describe.skip;

const sfx = randomBytes(4).toString("hex");
const domain = `p2-${sfx}.test`;
const me = `me@${domain}`;
const DAY = 86_400_000;

const convex = (args: string[]) => execFileSync("pnpm", ["exec", "convex", ...args], { env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8" });
const convexRun = (fn: string, a: unknown) => convex(["run", fn, JSON.stringify(a)]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v).slice(0, 500)}`);
    await sleep(250);
    v = await fn();
  }
  return v;
}

const ICS = [
  "BEGIN:VCALENDAR",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  `UID:review-${sfx}@cal.example`,
  "DTSTART:20261203T150000Z",
  "DTEND:20261203T160000Z",
  "SUMMARY:Design review",
  "ORGANIZER;CN=Maya:mailto:maya@northwind.studio",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

run("Phase 2 productivity on a live deployment", () => {
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  let fake: Fake;
  let token = "";
  let routeId = "";
  let secret = "";
  let svix = 0;
  let n = 0;

  const deliver = async (type: string, data: Record<string, unknown>) => {
    const body = JSON.stringify({ type, created_at: new Date().toISOString(), data });
    const id = `msg_p2_${sfx}_${++svix}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
    expect((await fetch(`${SITE}/webhooks/resend/${routeId}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } })).status).toBe(200);
  };
  /** Delivers a message and waits until it's stored; returns its thread. */
  const receive = async (e: Partial<Inbound> & { from: string; subject: string }) => {
    const id = `em_p2_${sfx}_${++n}`;
    const full: Inbound = { id, to: [me], message_id: `<m${n}-${sfx}@x.test>`, text: e.text ?? "Hello there.", headers: {}, ...e };
    fake.inbound.set(id, full);
    await deliver("email.received", { email_id: id });
    await waitFor(async () => convexRun("mail:seen", { resendId: id }), (o) => o.includes("stored") || o.includes("dropped"));
    const r = await client.query(api.mail.search, { sessionToken: token, q: `in:all subject:"${e.subject}"` });
    return r.results[0];
  };
  const list = (box: "inbox" | "later" | "aside" | "snoozed" | "screener" | "spam" | "archive" | "sent", extra: Record<string, unknown> = {}) =>
    client.query(api.mail.listThreads, { sessionToken: token, box, paginationOpts: { numItems: 100, cursor: null }, ...extra }).then((r) => r.page);
  const thread = (threadId: Id<"threads">) => client.query(api.mail.thread, { sessionToken: token, threadId });
  const startReply = async (threadId: Id<"threads">) => {
    const t = await thread(threadId);
    return client.mutation(api.drafts.start, { sessionToken: token, mode: "reply", messageId: t!.messages.at(-1)!.id });
  };

  beforeAll(async () => {
    fake = await startFakeResend(sfx);
    convex(["env", "set", "RESEND_API_BASE", fake.base]);
    const ring: Keyring = { current: 1, keys: { "1": KEY! } };
    const username = `p2-${sfx}`;
    const password = `p2-pw-${sfx}`;
    secret = "whsec_" + randomBytes(24).toString("base64");
    routeId = `route-p2-${sfx}`;
    const out = convexRun("users:createUser", {
      username,
      passwordHash: await hashSecret(password),
      recoveryHashes: [],
      connection: {
        kind: "apiKey",
        credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "fake", sfx].join("_") }), ring),
        webhookId: `wh_p2_${sfx}`,
        routeId,
        webhookSecret: await encrypt(JSON.stringify(secret), ring),
      },
    });
    const userId = JSON.parse(out).userId;
    const s = await client.action(api.account.signIn, { username, password, device: "p2 test" });
    if (!s.ok) throw new Error(s.error);
    token = s.sessionToken;
    const ok = (record: string, type: string) => ({ record, name: domain, type, value: "x", status: "verified" });
    const domainId = JSON.parse(
      convexRun("domains:upsert", { userId, domain: { id: `dom_p2_${sfx}`, name: domain, status: "verified", region: "us-east-1", sending: true, receiving: true, records: [ok("DKIM", "TXT"), ok("Receiving MX", "MX")] } }),
    );
    const addressId = await client.mutation(api.domains.createAddress, { sessionToken: token, domainId, localPart: "me", displayName: "Mia" });
    await client.mutation(api.domains.updateAddress, { sessionToken: token, addressId, signature: "Mia · Halcyon" });
  }, 120_000);

  afterAll(() => {
    fake?.close();
    convex(["env", "remove", "RESEND_API_BASE"]);
  });

  it("starts with calm defaults and saves settings", async () => {
    const s = await client.query(api.settings.get, { sessionToken: token });
    expect(s).toMatchObject({ viewMode: "classic", undoSeconds: 10, screener: false, coach: true, onboarded: false });
    await client.mutation(api.settings.update, { sessionToken: token, viewMode: "tabs", undoSeconds: 2, onboarded: true });
    expect(await client.query(api.settings.get, { sessionToken: token })).toMatchObject({ viewMode: "tabs", undoSeconds: 2 });
  });

  it("remembers the phone lessons separately from desktop onboarding", async () => {
    // Onboarded on desktop above, but a first phone still gets its lessons.
    expect((await client.query(api.settings.get, { sessionToken: token }))?.phoneLessonsAt).toBeUndefined();
    await client.mutation(api.settings.update, { sessionToken: token, phoneLessons: true });
    expect((await client.query(api.settings.get, { sessionToken: token }))?.phoneLessonsAt).toBeGreaterThan(0);
    await client.mutation(api.settings.update, { sessionToken: token, phoneLessons: false });
    expect((await client.query(api.settings.get, { sessionToken: token }))?.phoneLessonsAt).toBeUndefined();
  });

  it("runs rules at ingest: label, file away, mark read, forward", async () => {
    await expect(client.mutation(api.rules.save, { sessionToken: token, name: "", enabled: true, when: {}, then: { markRead: true } })).rejects.toThrow(/condition/);
    await client.mutation(api.rules.save, { sessionToken: token, name: "CI", enabled: true, when: { from: "orbit.ci" }, then: { label: "CI", moveTo: "archive", markRead: true, forwardTo: "ops@team.test" } });
    const before = fake.sent.length;
    const t = await receive({ from: "builds@orbit.ci", subject: "Build 12 passed" });
    expect(t).toMatchObject({ folder: "archive", unread: false, labels: ["CI"] });
    const fwd = await waitFor(async () => fake.sent.slice(before), (s) => s.length === 1);
    expect(fwd[0]).toMatchObject({ to: ["ops@team.test"], subject: "Fwd: Build 12 passed", from: `Mia <${me}>` });
    expect((await client.query(api.rules.list, { sessionToken: token }))[0].hits).toBe(1);
    expect((await client.query(api.mail.search, { sessionToken: token, q: "label:ci in:all" })).results).toHaveLength(1);
  });

  it("sends obvious spam to Spam with reasons, and learns from Mark as spam / Not spam", async () => {
    const bad = await receive({ from: "security@paypa1-alerts.test", subject: "Your account has been suspended", authentication: { spf: "fail", dkim: "fail", dmarc: "fail" } });
    expect(bad.folder).toBe("spam");
    expect((await thread(bad.id))!.messages[0].spam!.reasons).toContain("DMARC failed");

    const promo = await receive({ from: "deals@shop.test", subject: "Weekly deals" });
    expect(promo.folder).toBe("inbox");
    await client.mutation(api.mail.markSpam, { sessionToken: token, threadIds: [promo.id], spam: true });
    expect((await receive({ from: "deals@shop.test", subject: "More deals" })).folder).toBe("spam");
    await client.mutation(api.mail.markSpam, { sessionToken: token, threadIds: [promo.id], spam: false });
    expect((await receive({ from: "deals@shop.test", subject: "Deals again" })).folder).toBe("inbox");
  });

  it("screens first-time senders, lets known people through, and approves into a category", async () => {
    await client.mutation(api.settings.update, { sessionToken: token, screener: true });
    const fresh = await receive({ from: "hello@fieldnotes.news", subject: "Issue 1" });
    expect(fresh.folder).toBe("screener");
    expect((await client.query(api.mail.counts, { sessionToken: token }))!.screener).toBe(1);
    // Someone I wrote to first skips it.
    const d = await client.mutation(api.drafts.start, { sessionToken: token, mode: "new", to: "priya@raman.test" });
    await client.mutation(api.drafts.save, { sessionToken: token, draftId: d, subject: "Coffee?", body: "Tuesday?" });
    expect((await client.action(api.sendActions.send, { sessionToken: token, draftId: d })).ok).toBe(true);
    expect((await receive({ from: "priya@raman.test", subject: "Re: Coffee?" })).folder).not.toBe("screener");

    const r = await client.mutation(api.mail.screen, { sessionToken: token, threadId: fresh.id, approve: true, kind: "newsletter" });
    expect(r).toEqual({ sender: "hello@fieldnotes.news", moved: 1 });
    expect((await thread(fresh.id))).toMatchObject({ folder: "inbox", kind: "newsletter" });
    expect(await receive({ from: "hello@fieldnotes.news", subject: "Issue 2" })).toMatchObject({ folder: "inbox", kind: "newsletter" });
    expect((await list("inbox", { kinds: ["newsletter"] })).map((x) => x.subject)).toEqual(expect.arrayContaining(["Issue 1", "Issue 2"]));
    await client.mutation(api.settings.update, { sessionToken: token, screener: false });
  });

  it("snoozes and brings threads back when they're due", async () => {
    const t = await receive({ from: "jonah@field.test", subject: "Notes from Thursday" });
    await expect(client.mutation(api.mail.snooze, { sessionToken: token, threadIds: [t.id], until: Date.now() - 1 })).rejects.toThrow(/future/);
    await client.mutation(api.mail.snooze, { sessionToken: token, threadIds: [t.id], until: Date.now() + 60 * 60_000 });
    expect((await list("snoozed")).map((x) => x.id)).toContain(t.id);
    convexRun("mail:wakeDue", { now: Date.now() + 2 * 60 * 60_000 });
    expect(await thread(t.id)).toMatchObject({ folder: "inbox", unread: true, snoozedUntil: null });
  });

  it("holds a send for the undo window, cancels with Z, and sends later at a chosen time", async () => {
    const t = await receive({ from: "dan@northwind.studio", subject: "Lisbon contract" });
    const draftId = await startReply(t.id);
    expect((await client.query(api.drafts.get, { sessionToken: token, draftId }))!.body).toContain("-- \nMia · Halcyon\n\nOn ");
    const before = fake.sent.length;
    const q = await client.mutation(api.drafts.queueSend, { sessionToken: token, draftId });
    expect(q.kind).toBe("undo");
    expect(await client.mutation(api.drafts.cancelSend, { sessionToken: token, draftId })).toEqual({ ok: true });
    await sleep(3000);
    expect(fake.sent.length).toBe(before);
    expect((await client.query(api.drafts.get, { sessionToken: token, draftId }))!.sendAt).toBeNull();

    await client.mutation(api.drafts.queueSend, { sessionToken: token, draftId });
    await waitFor(() => client.query(api.drafts.get, { sessionToken: token, draftId }), (x) => x === null, 15_000);
    expect(fake.sent.length).toBe(before + 1);

    const later = await client.mutation(api.drafts.start, { sessionToken: token, mode: "new", to: "dan@northwind.studio" });
    await expect(client.mutation(api.drafts.queueSend, { sessionToken: token, draftId: later, at: Date.now() + 1000 })).rejects.toThrow(/a minute from now/);
    const at = Date.now() + 3 * 60 * 60_000;
    expect(await client.mutation(api.drafts.queueSend, { sessionToken: token, draftId: later, at })).toEqual({ sendAt: at, kind: "later" });
    expect((await client.query(api.mail.counts, { sessionToken: token }))!.scheduled).toBe(1);
    await client.mutation(api.drafts.cancelSend, { sessionToken: token, draftId: later });
    await client.mutation(api.drafts.discard, { sessionToken: token, draftId: later });
  });

  it("brings a thread back with No reply yet, and an answer cancels the reminder", async () => {
    const quiet = await receive({ from: "ana@northwind.studio", subject: "Brand refresh" });
    const d1 = await startReply(quiet.id);
    await client.mutation(api.drafts.save, { sessionToken: token, draftId: d1, followUpDays: 3 });
    expect((await client.action(api.sendActions.send, { sessionToken: token, draftId: d1 })).ok).toBe(true);
    await client.mutation(api.mail.move, { sessionToken: token, threadIds: [quiet.id], folder: "archive" });
    convexRun("mail:wakeDue", { now: Date.now() + 4 * DAY });
    expect(await thread(quiet.id)).toMatchObject({ folder: "inbox", noReply: true });

    const answered = await receive({ from: "lee@northwind.studio", subject: "Budget" });
    const d2 = await startReply(answered.id);
    await client.mutation(api.drafts.save, { sessionToken: token, draftId: d2, followUpDays: 3 });
    await client.action(api.sendActions.send, { sessionToken: token, draftId: d2 });
    // Same subject and people within a week: threads onto the conversation and cancels the reminder.
    await receive({ from: "lee@northwind.studio", subject: "Re: Budget" });
    expect((await thread(answered.id))!.messages).toHaveLength(3);
    convexRun("mail:wakeDue", { now: Date.now() + 4 * DAY });
    expect((await thread(answered.id))!.noReply).toBe(false);
  });

  it("clears Reply later by replying, and counts what's done today", async () => {
    const t = await receive({ from: "sam@studio.test", subject: "Quick question" });
    await client.mutation(api.mail.move, { sessionToken: token, threadIds: [t.id], folder: "later" });
    expect((await list("later")).map((x) => x.id)).toContain(t.id);
    const before = (await client.query(api.settings.get, { sessionToken: token }))!.doneToday?.count ?? 0;
    const d = await startReply(t.id);
    await client.action(api.sendActions.send, { sessionToken: token, draftId: d });
    expect((await thread(t.id))!.folder).toBe("archive");
    expect((await client.query(api.settings.get, { sessionToken: token }))!.doneToday!.count).toBe(before + 1);
  });

  it("unsubscribes by email when a list offers mailto", async () => {
    const t = await receive({ from: "news@letters.test", subject: "Issue 9", headers: { "list-unsubscribe": `<mailto:unsub-${sfx}@letters.test?subject=stop>`, "list-id": "Letters <weekly.letters.test>" } });
    expect(t.kind).toBe("newsletter");
    const m = (await thread(t.id))!.messages[0];
    expect(m.unsubscribe).toEqual({ mailto: `unsub-${sfx}@letters.test`, oneClick: false }); // the query is dropped on purpose (header/body injection)
    const before = fake.sent.length;
    expect(await client.action(api.mailActions.unsubscribe, { sessionToken: token, messageId: m.id })).toEqual({ ok: true, how: "email", to: `unsub-${sfx}@letters.test` });
    expect(fake.sent[before]).toMatchObject({ to: [`unsub-${sfx}@letters.test`], subject: "unsubscribe", text: "unsubscribe" });
    expect((await thread(t.id))!.messages[0].unsubscribedAt).toEqual(expect.any(Number));
  });

  it("reads calendar invites and answers the organizer", async () => {
    const t = await receive({
      from: "maya@northwind.studio",
      subject: "Invitation: Design review",
      attachments: [{ id: "ics1", filename: "invite.ics", content_type: "text/calendar", content_disposition: "attachment", body: ICS }],
    });
    const m = (await thread(t.id))!.messages[0];
    expect(m.invite).toMatchObject({ method: "REQUEST", summary: "Design review", organizer: "maya@northwind.studio", start: Date.UTC(2026, 11, 3, 15) });
    const before = fake.sent.length;
    expect(await client.action(api.mailActions.respondInvite, { sessionToken: token, messageId: m.id, answer: "ACCEPTED" })).toMatchObject({ ok: true, organizer: expect.any(String) });
    const out = fake.sent[before] as { to: string[]; subject: string; attachments: { content: string; content_type: string }[] };
    expect(out.to).toEqual(["maya@northwind.studio"]);
    expect(out.subject).toBe("Accepted: Design review");
    expect(out.attachments[0].content_type).toMatch(/^text\/calendar; method=REPLY/);
    expect(Buffer.from(out.attachments[0].content, "base64").toString()).toContain(`PARTSTAT=ACCEPTED`);
    expect((await thread(t.id))!.messages[0].invite!.response).toBe("ACCEPTED");
  });

  it("turns a sender into an inbox: live count, retroactive, out of the main inbox, and back", async () => {
    const p = await client.query(api.senderInboxes.preview, { sessionToken: token, address: "maya@northwind.studio" });
    expect(p).toMatchObject({ shared: false, domain: "northwind.studio", company: "Northwind" });
    expect(p!.domainCount).toBeGreaterThan(p!.addressCount);
    expect(p!.people.length).toBeGreaterThanOrEqual(3);
    await expect(client.mutation(api.senderInboxes.create, { sessionToken: token, name: "x", match: [{ kind: "domain", value: "gmail.com" }], keepInInbox: true, includeReplies: true })).rejects.toThrow(/shared/);

    const id = await client.mutation(api.senderInboxes.create, { sessionToken: token, name: "", match: [{ kind: "domain", value: "@Northwind.studio" }], keepInInbox: false, includeReplies: true });
    const inside = await client.query(api.senderInboxes.threads, { sessionToken: token, id });
    expect(inside!.length).toBeGreaterThanOrEqual(3);
    const inbox = await list("inbox");
    expect(inbox.some((x) => inside!.some((y) => y.id === x.id))).toBe(false);
    // New mail matches on arrival.
    const fresh = await receive({ from: "jonas@northwind.studio", subject: "Round two" });
    expect((await list("inbox")).some((x) => x.id === fresh.id)).toBe(false);
    expect((await client.query(api.senderInboxes.list, { sessionToken: token }))[0]).toMatchObject({ name: "northwind.studio", unread: expect.any(Number) });
    await client.mutation(api.senderInboxes.remove, { sessionToken: token, id });
    expect((await list("inbox")).some((x) => x.id === fresh.id)).toBe(true);
  });

  it("suggests contacts, keeps templates, labels and categories", async () => {
    expect((await client.query(api.people.suggest, { sessionToken: token, q: "pri" }))[0]).toMatchObject({ address: "priya@raman.test", sent: 1 });
    await client.mutation(api.templates.save, { sessionToken: token, kind: "snippet", name: "Thanks", body: "Thanks {{firstName}}!" });
    expect((await client.query(api.templates.list, { sessionToken: token })).map((t) => t.name)).toEqual(["Thanks"]);

    const t = await receive({ from: "orders@lumen.test", subject: "Receipt for order 7" });
    expect(t.kind).toBe("record");
    await client.mutation(api.mail.setKind, { sessionToken: token, threadIds: [t.id], kind: "update", forSender: true });
    expect((await receive({ from: "orders@lumen.test", subject: "Receipt for order 8" })).kind).toBe("update");
    await client.mutation(api.mail.setLabels, { sessionToken: token, threadIds: [t.id], add: ["Expenses", "expenses"] });
    expect((await thread(t.id))!.labels).toEqual(["Expenses"]);
    expect((await list("inbox", { label: "expenses" })).map((x) => x.id)).toEqual([t.id]);
    expect((await client.query(api.mail.counts, { sessionToken: token }))!.labels).toContain("Expenses");
  });
});
