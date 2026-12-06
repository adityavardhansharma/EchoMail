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
    return JSON.parse(await waitFor(async () => convexRun("mail:seen", { resendId: id }), (o) => !!o.trim() && o.trim() !== "null" && !o.includes("queued"))) as string;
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

  it("shares an inbox: invite, assign, notes, presence, and a member's reply goes out from the shared address", async () => {
    const o = users.owner.token;
    const m = users.mate.token;
    await expect(client.mutation(api.shared.invite, { sessionToken: m, addressId: supportId, username: users.owner.username, role: "member" })).rejects.toThrow(/owner/);
    const inviteId = await client.mutation(api.shared.invite, { sessionToken: o, addressId: supportId, username: users.mate.username, role: "viewer" });
    const mine = await client.query(api.shared.mine, { sessionToken: m });
    expect(mine.invites).toEqual([expect.objectContaining({ id: inviteId, address: support, role: "viewer" })]);
    expect(await client.query(api.shared.list, { sessionToken: m, addressId: supportId, view: "open" })).toBeNull();
    await client.mutation(api.shared.respond, { sessionToken: m, memberId: inviteId, accept: true });

    expect(await receive({ from: "bo@client.test", to: [support], subject: "Login broken" })).toBe("stored");
    const list = (await client.query(api.shared.list, { sessionToken: m, addressId: supportId, view: "open" }))!;
    expect(list.role).toBe("viewer");
    const th = list.rows.find((r) => r.subject === "Login broken")!;
    expect(th).toMatchObject({ teamStatus: "open", assignee: null });
    await expect(client.mutation(api.shared.assign, { sessionToken: m, threadId: th.id, assigneeId: users.mate.userId })).rejects.toThrow(/Viewers/);
    await client.mutation(api.shared.addNote, { sessionToken: m, threadId: th.id, body: "Probably the SSO change." });

    await client.mutation(api.shared.setRole, { sessionToken: o, memberId: inviteId, role: "member" });
    await client.mutation(api.shared.assign, { sessionToken: o, threadId: th.id, assigneeId: users.mate.userId });
    await client.mutation(api.shared.heartbeat, { sessionToken: m, threadId: th.id, state: "replying" });
    const seen = (await client.query(api.shared.thread, { sessionToken: o, threadId: th.id }))!;
    expect(seen.presence).toEqual([{ username: users.mate.username, state: "replying" }]);
    expect(seen.notes[0]).toMatchObject({ author: users.mate.username, body: "Probably the SSO change." });
    expect((await client.query(api.shared.list, { sessionToken: m, addressId: supportId, view: "mine" }))!.rows.map((r) => r.id)).toEqual([th.id]);

    const draftId = await client.mutation(api.shared.startReply, { sessionToken: m, threadId: th.id, mode: "reply" });
    await client.mutation(api.drafts.save, { sessionToken: m, draftId, body: "Fixed now, try again." });
    const before = fake.sent.length;
    const sent = await client.action(api.sendActions.send, { sessionToken: m, draftId });
    expect(sent).toEqual({ ok: true, threadId: th.id });
    expect(sentSince(before)[0]).toMatchObject({ from: `Support <${support}>`, to: ["bo@client.test"] });
    const after = (await client.query(api.shared.thread, { sessionToken: o, threadId: th.id }))!;
    expect(after.teamStatus).toBe("pending");
    expect(after.messages.at(-1)).toMatchObject({ direction: "out", sentBy: users.mate.username });

    // The customer answers: back to open.
    await receive({ from: "bo@client.test", to: [support], subject: "Re: Login broken" });
    expect((await client.query(api.shared.thread, { sessionToken: m, threadId: th.id }))!.teamStatus).toBe("open");
    await client.mutation(api.shared.setStatus, { sessionToken: m, threadIds: [th.id], status: "done" });
    expect((await client.query(api.shared.list, { sessionToken: m, addressId: supportId, view: "done" }))!.rows.map((r) => r.id)).toContain(th.id);
  });

  // ---------------- Phase 5 ----------------

  let listId = "" as Id<"lists">;
  let broadcastId = "" as Id<"broadcasts">;

  it("builds a list by hand and by CSV, and keeps unsubscribed people unsubscribed", async () => {
    const t = users.owner.token;
    listId = await client.mutation(api.lists.create, { sessionToken: t, name: "Product updates" });
    expect(await client.mutation(api.lists.addContacts, { sessionToken: t, listId, source: "csv", contacts: [{ email: "Ana <ana@client.test>", fields: { company: "Northwind" }, tags: ["vip"] }, { email: "cy@client.test", name: "Cy Ode" }, { email: "nope" }] })).toEqual({ added: 2, updated: 0, invalid: 1 });
    const c = (await client.query(api.lists.contacts, { sessionToken: t, listId }))!;
    expect(c.total).toBe(2);
    const cy = c.contacts.find((x) => x.email === "cy@client.test")!;
    await client.mutation(api.lists.updateContact, { sessionToken: t, contactId: cy.id, status: "unsubscribed" });
    await client.mutation(api.lists.addContacts, { sessionToken: t, listId, source: "csv", contacts: [{ email: "cy@client.test" }] });
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "unsubscribed" }))!.total).toBe(1);
    expect(await client.query(api.lists.reach, { sessionToken: t, listId, segment: { tags: ["vip"] } })).toBe(1);
  });

  it("collects signups with double opt-in through the hosted endpoint", async () => {
    const t = users.owner.token;
    const formId = await client.mutation(api.lists.saveForm, { sessionToken: t, listId, name: "Join", doubleOptIn: true, fromAddressId: newsId, tags: "website" });
    const form = (await client.query(api.lists.forms, { sessionToken: t })).find((f) => f.id === formId)!;
    expect((await fetch(`${SITE}/forms/${form.publicId}`)).status).toBe(200);
    // The honeypot quietly drops bots.
    expect((await fetch(`${SITE}/forms/${form.publicId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "bot@spam.test", website: "x" }) })).status).toBe(200);
    const before = fake.sent.length;
    const res = await fetch(`${SITE}/forms/${form.publicId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "dee@client.test", name: "Dee", plan: "pro" }) });
    expect(await res.json()).toEqual({ ok: true, message: "Check your inbox and confirm your subscription." });
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "pending" }))!.contacts.map((x) => x.email)).toEqual(["dee@client.test"]);
    const mail = (await waitFor(async () => sentSince(before), (s) => s.length > 0))[0];
    expect(mail).toMatchObject({ from: `Halcyon <${news}>`, to: ["dee@client.test"] });
    const link = mail.text.match(/https?:\/\/\S+\/lists\/confirm\?t=\S+/)![0];
    expect((await fetch(local(link.replace(/t=[^&]+/, "t=forged.1.AAAAAAAAAAAAAAAAAAAAAAAA")))).status).toBe(400);
    expect((await fetch(local(link))).status).toBe(200);
    const dee = (await client.query(api.lists.contacts, { sessionToken: t, listId, status: "subscribed" }))!.contacts.find((x) => x.email === "dee@client.test")!;
    expect(dee).toMatchObject({ tags: ["website"], fields: { plan: "pro" }, source: "form" });
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "pending" }))!.total).toBe(0);
    expect((await fetch(`${SITE}/forms/nope`, { method: "POST", body: "email=a@b.test", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status).toBe(400);

    // Without CLIENT_IP_HEADER, client-supplied forwarding headers are ignored (the per-form limit still applies).
    for (let i = 0; i < 21; i++) {
      const r = await fetch(`${SITE}/forms/${form.publicId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.77", "X-Forwarded-For": "198.51.100.77" },
        body: JSON.stringify({ email: `nohdr-${i}@client.test` }),
      });
      expect(r.status).toBe(200);
    }

    // With CLIENT_IP_HEADER=x-forwarded-for, forged leftmost values cannot bypass the rightmost proxy-appended IP limit.
    convex(["env", "set", "CLIENT_IP_HEADER", "x-forwarded-for"]);
    let hit429 = false;
    try {
      for (let i = 0; i < 25; i++) {
        const r = await fetch(`${SITE}/forms/${form.publicId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.0.${i + 1}, 198.51.100.9` },
          body: JSON.stringify({ email: `xff-${i}@client.test` }),
        });
        if (r.status === 429) { hit429 = true; break; }
      }
    } finally {
      try { convex(["env", "remove", "CLIENT_IP_HEADER"]); } catch { /* ignore if unset */ }
    }
    expect(hit429).toBe(true);
  });

  it("sends a broadcast with personal fields, unsubscribe headers and a postal footer", async () => {
    const t = users.owner.token;
    broadcastId = await client.mutation(api.broadcasts.create, { sessionToken: t });
    await client.mutation(api.broadcasts.save, {
      sessionToken: t,
      id: broadcastId,
      name: "November news",
      subject: "News for {{firstName|you}}",
      fromAddressId: newsId,
      replyToAddressId: supportId,
      listId,
      blocks: [{ type: "heading", text: "Hi {{firstName|there}}" }, { type: "text", text: "We shipped it at {{field.company|your company}}." }, { type: "button", label: "Read", url: "https://halcyon.test/n" }],
    });
    await expect(client.mutation(api.broadcasts.schedule, { sessionToken: t, id: broadcastId })).rejects.toThrow(/postal address/);
    await client.mutation(api.settings.update, { sessionToken: t, postalAddress: "1 Harbour Road\nBristol" });

    const tBefore = fake.sent.length;
    expect(await client.action(api.broadcastActions.sendTest, { sessionToken: t, id: broadcastId, to: "me@client.test" })).toEqual({ ok: true });
    expect(sentSince(tBefore)[0].subject).toMatch(/^\[Test\] News for /);

    const before = fake.sent.length;
    await client.mutation(api.broadcasts.schedule, { sessionToken: t, id: broadcastId });
    const b = await waitFor(async () => (await client.query(api.broadcasts.get, { sessionToken: t, id: broadcastId }))!, (x) => x.status === "sent");
    expect(b).toMatchObject({ recipients: 2, sentCount: 2 });
    const out = sentSince(before).filter((s) => s.headers?.["X-EchoMail-Broadcast"] === broadcastId);
    expect(out.map((s) => s.to[0]).sort()).toEqual(["Ana <ana@client.test>", "Dee <dee@client.test>"]);
    const ana = out.find((s) => s.to[0].includes("ana"))!;
    expect(ana).toMatchObject({ subject: "News for Ana", reply_to: [support], from: `Halcyon <${news}>` });
    expect(ana.html).toContain("We shipped it at Northwind.");
    expect(ana.html).toContain("1 Harbour Road<br>Bristol");
    expect(ana.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(ana.headers!.References).toMatch(/^<bc-/);
    expect(fake.webhookCalls.some((c) => c.startsWith("PATCH /webhooks/"))).toBe(false); // new accounts already have every event
  });

  it("fills the report from webhook events, unsubscribes by link, and threads replies", async () => {
    const t = users.owner.token;
    const report = (await client.query(api.broadcasts.report, { sessionToken: t, id: broadcastId }))!;
    const ana = report.rows.find((r) => r.email === "ana@client.test")!;
    const anaSend = fake.sent.findIndex((s) => (s as Sent).headers?.["X-EchoMail-Broadcast"] === broadcastId && (s as Sent).to[0].includes("ana"));
    const resendId = `sent_${anaSend + 1}_${sfx}`;
    for (const type of ["email.delivered", "email.opened", "email.opened", "email.clicked"]) await deliverEvent("owner", type, { email_id: resendId });
    const dee = report.rows.find((r) => r.email === "dee@client.test")!;
    const deeSend = fake.sent.findIndex((s) => (s as Sent).headers?.["X-EchoMail-Broadcast"] === broadcastId && (s as Sent).to[0].includes("dee"));
    await deliverEvent("owner", "email.bounced", { email_id: `sent_${deeSend + 1}_${sfx}`, bounce: { type: "Permanent" } });
    const stats = await waitFor(async () => (await client.query(api.broadcasts.get, { sessionToken: t, id: broadcastId }))!.stats, (s) => s.bounced === 1 && s.clicked === 1);
    expect(stats).toMatchObject({ delivered: 1, opened: 1, clicked: 1, bounced: 1 });
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "bounced" }))!.contacts.map((c) => c.id)).toEqual([dee.contactId]);
    const activity = (await client.query(api.lists.activity, { sessionToken: t, contactId: ana.contactId }))!;
    expect(activity.contact).toMatchObject({ opens: 1, clicks: 1 });

    // Unsubscribe: GET shows a button, POST does it.
    const unsub = (fake.sent[anaSend] as Sent).headers!["List-Unsubscribe"].slice(1, -1);
    const page = await fetch(local(unsub));
    expect(await page.text()).toContain("Unsubscribe?");
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "subscribed" }))!.total).toBe(1);
    expect((await fetch(local(unsub), { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status).toBe(200);
    expect((await client.query(api.lists.contacts, { sessionToken: t, listId, status: "subscribed" }))!.total).toBe(0);
    expect((await client.query(api.broadcasts.get, { sessionToken: t, id: broadcastId }))!.stats.unsubscribed).toBe(1);

    // A reply referencing the broadcast lands in its thread.
    const refs = (fake.sent[anaSend] as Sent).headers!.References;
    await receive({ from: "ana@client.test", to: [support], subject: "Re: News for Ana", headers: { references: refs, "in-reply-to": (fake.sent[anaSend] as Sent).headers!["Message-ID"] } });
    expect((await client.query(api.broadcasts.report, { sessionToken: t, id: broadcastId }))!.replies).toBe(1);
  });

  it("deletes an account with everything in it", async () => {
    const m = users.mate;
    expect((await client.action(api.account.deleteAccount, { sessionToken: m.token, password: m.password, confirm: "someone-else" })).ok).toBe(false);
    const r = await client.action(api.account.deleteAccount, { sessionToken: m.token, password: m.password, confirm: m.username });
    expect(r.ok).toBe(true);
    expect(fake.webhookCalls).toContain(`DELETE /webhooks/wh_p45_mate_${sfx}`);
    expect(await client.query(api.sessions.me, { sessionToken: m.token })).toBeNull();
    expect((await client.action(api.account.signIn, { username: m.username, password: m.password, device: "x" })).ok).toBe(false);
    // The owner's shared inbox no longer lists them.
    expect(await client.query(api.shared.members, { sessionToken: users.owner.token, addressId: supportId })).toEqual([]);
  });
});
