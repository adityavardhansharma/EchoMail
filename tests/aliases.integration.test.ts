// Phase 3 end to end on a live local deployment with a fake Resend:
// aliases into an inbox and the Feed, sending from an alias, leak warnings, turning off and deleting,
// outside mailboxes (confirm link), forwarding through reverse aliases, replies from outside, catch-all.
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
const domain = `p3-${sfx}.test`;
const relay = `relay.${domain}`;
const me = `me@${domain}`;
const outside = `mia-${sfx}@outside.test`;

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

type Sent = { from: string; to: string[]; subject: string; text: string; html: string; reply_to?: string[]; headers?: Record<string, string>; attachments?: { filename: string; content: string }[] };

run("Phase 3 aliases on a live deployment", () => {
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  let fake: Fake;
  let token = "";
  let routeId = "";
  let secret = "";
  let userId = "" as Id<"users">;
  let relayId = "" as Id<"domains">;
  let meId = "" as Id<"addresses">;
  let svix = 0;
  let n = 0;

  const deliver = async (data: Record<string, unknown>) => {
    const body = JSON.stringify({ type: "email.received", created_at: new Date().toISOString(), data });
    const id = `msg_p3_${sfx}_${++svix}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
    expect((await fetch(`${SITE}/webhooks/resend/${routeId}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } })).status).toBe(200);
  };
  /** Delivers a message and waits for ingest; returns the outcome (stored, forwarded, relayed, blocked, dropped). */
  const receive = async (e: Partial<Inbound> & { from: string; to: string[]; subject: string }) => {
    const id = `em_p3_${sfx}_${++n}`;
    fake.inbound.set(id, { id, message_id: `<p3-${n}-${sfx}@x.test>`, text: e.text ?? "Hello.", headers: {}, ...e });
    await deliver({ email_id: id });
    const out = await waitFor(async () => convexRun("mail:seen", { resendId: id }), (o) => !!o.trim() && o.trim() !== "null" && !o.includes("queued"));
    return JSON.parse(out) as string;
  };
  const aliases = async () => (await client.query(api.aliases.list, { sessionToken: token }))!;
  const aliasBy = async (address: string) => (await aliases()).aliases.find((a) => a.address === address);
  const sentSince = (i: number) => fake.sent.slice(i) as Sent[];

  beforeAll(async () => {
    fake = await startFakeResend(sfx);
    convex(["env", "set", "RESEND_API_BASE", fake.base]);
    const ring: Keyring = { current: 1, keys: { "1": KEY! } };
    const username = `p3-${sfx}`;
    const password = `p3-pw-${sfx}`;
    secret = "whsec_" + randomBytes(24).toString("base64");
    routeId = `route-p3-${sfx}`;
    userId = JSON.parse(
      convexRun("users:createUser", {
        username,
        passwordHash: await hashSecret(password),
        recoveryHashes: [],
        connection: {
          kind: "apiKey",
          credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "fake", sfx].join("_") }), ring),
          webhookId: `wh_p3_${sfx}`,
          routeId,
          webhookSecret: await encrypt(JSON.stringify(secret), ring),
        },
      }),
    ).userId;
    const s = await client.action(api.account.signIn, { username, password, device: "p3 test" });
    if (!s.ok) throw new Error(s.error);
    token = s.sessionToken;
    const ok = (name: string) => [
      { record: "DKIM", name, type: "TXT", value: "x", status: "verified" },
      { record: "Receiving MX", name, type: "MX", value: "x", status: "verified" },
    ];
    const mainId = JSON.parse(convexRun("domains:upsert", { userId, domain: { id: `dom_p3_${sfx}`, name: domain, status: "verified", region: "us-east-1", sending: true, receiving: true, records: ok(domain) } }));
    relayId = JSON.parse(convexRun("domains:upsert", { userId, domain: { id: `dom_p3r_${sfx}`, name: relay, status: "verified", region: "us-east-1", sending: true, receiving: true, records: ok(relay) } }));
    meId = await client.mutation(api.domains.createAddress, { sessionToken: token, domainId: mainId, localPart: "me", displayName: "Mia" });
    await client.mutation(api.aliases.setDomainOptions, { sessionToken: token, domainId: relayId, forAliases: true });
  }, 120_000);

  afterAll(() => {
    fake?.close();
    convex(["env", "remove", "RESEND_API_BASE"]);
  });

  it("creates random and custom aliases on the alias subdomain", async () => {
    const r = await client.mutation(api.aliases.create, { sessionToken: token, label: "Streaming service" });
    expect(r.address).toMatch(new RegExp(`^[a-z]+\\.[a-z]+\\.\\d{2}@${relay.replace(/\./g, "\\.")}$`));
    const c = await client.mutation(api.aliases.create, { sessionToken: token, local: "Netflix", label: "Netflix" });
    expect(c.address).toBe(`netflix@${relay}`);
    await expect(client.mutation(api.aliases.create, { sessionToken: token, local: "netflix", label: "again" })).rejects.toThrow(/taken/);
    await expect(client.mutation(api.aliases.create, { sessionToken: token, local: "rv.mine", label: "x" })).rejects.toThrow(/reserved/);
    const list = await aliases();
    expect(list.domain).toMatchObject({ name: relay, forAliases: true });
    expect(list.aliases.find((a) => a.address === c.address)).toMatchObject({ kind: "custom", on: true, toAddress: me });
    const s = await client.query(api.aliases.suggestName, { sessionToken: token, seed: 42 });
    expect(s!.address.endsWith(`@${relay}`)).toBe(true);
  });

  it("delivers alias mail into the inbox, replies from the alias, and warns on unrelated senders", async () => {
    expect(await receive({ from: "info@mailer.netflix.com", to: [`netflix@${relay}`], subject: "Your plan" })).toBe("stored");
    const found = await client.query(api.mail.search, { sessionToken: token, q: `alias:netflix@${relay}` });
    const t = found.results[0];
    expect(t).toMatchObject({ addressId: meId, subject: "Your plan" });
    const thread = await client.query(api.mail.thread, { sessionToken: token, threadId: t.id });
    expect(thread!.alias).toMatchObject({ address: `netflix@${relay}`, label: "Netflix", on: true, leak: null });
    expect(await aliasBy(`netflix@${relay}`)).toMatchObject({ received: 1, trusted: ["netflix.com"] });

    const draftId = await client.mutation(api.drafts.start, { sessionToken: token, mode: "reply", messageId: thread!.messages[0].id });
    const draft = await client.query(api.drafts.get, { sessionToken: token, draftId });
    expect(draft!.fromAliasId).not.toBeNull();
    const before = fake.sent.length;
    expect((await client.action(api.sendActions.send, { sessionToken: token, draftId })).ok).toBe(true);
    expect(sentSince(before)[0]).toMatchObject({ from: `netflix@${relay}`, to: ["info@mailer.netflix.com"] });
    expect(sentSince(before)[0].text).not.toContain(me);

    await receive({ from: "deals@spammy.biz", to: [`netflix@${relay}`], subject: "Win big" });
    const leaky = await aliasBy(`netflix@${relay}`);
    expect(leaky!.leak).toMatchObject({ domains: ["spammy.biz"], messages: 1 });
    expect(leaky!.sent).toBe(1);
    await client.mutation(api.aliases.trustLeak, { sessionToken: token, id: leaky!.id });
    expect((await aliasBy(`netflix@${relay}`))!.leak).toBeNull();

    await receive({ from: "pushy@shady.biz", to: [`netflix@${relay}`], subject: "Last chance" });
    expect((await aliasBy(`netflix@${relay}`))!.leak).toMatchObject({ domains: ["shady.biz"], messages: 1 });
    await client.mutation(api.aliases.blockLeak, { sessionToken: token, id: leaky!.id });
    expect((await aliasBy(`netflix@${relay}`))!.leak).toBeNull();
    expect(await receive({ from: "pushy@shady.biz", to: [`netflix@${relay}`], subject: "Still here" })).toBe("stored");
    const blockedSearch = await client.query(api.mail.search, { sessionToken: token, q: "Still here in:spam" });
    expect(blockedSearch.results).toHaveLength(1);
  });

  it("blocks mail to a turned-off alias, and delivers into the Feed when asked", async () => {
    const a = (await aliasBy(`netflix@${relay}`))!;
    await client.mutation(api.aliases.update, { sessionToken: token, id: a.id, on: false });
    expect(await receive({ from: "info@netflix.com", to: [a.address], subject: "Are you still watching" })).toBe("blocked");
    expect(await receive({ from: "info@netflix.com", to: [`me@${relay}`], received_for: [a.address], subject: "Header To spoof" } as never)).toBe("blocked");
    expect((await aliasBy(a.address))!.blocked).toBe(2);
    await client.mutation(api.aliases.update, { sessionToken: token, id: a.id, on: true });

    const feed = await client.mutation(api.aliases.create, { sessionToken: token, local: "fieldnotes", label: "Fieldnotes", toAddressId: meId, toKind: "newsletter" });
    expect(await receive({ from: "issue@fieldnotes.news", to: [feed.address], subject: "Issue 112" })).toBe("stored");
    const r = await client.query(api.mail.search, { sessionToken: token, q: `alias:${feed.address}` });
    expect(r.results[0].kind).toBe("newsletter");
  });

  it("confirms an outside mailbox by link before forwarding to it", async () => {
    const before = fake.sent.length;
    const destId = await client.mutation(api.aliases.addDestination, { sessionToken: token, email: outside });
    await expect(client.mutation(api.aliases.create, { sessionToken: token, local: "shop", label: "Lumen", forwardTo: [destId] })).rejects.toThrow(/hasn't confirmed/);
    const mail = (await waitFor(async () => sentSince(before), (s) => s.length > 0))[0];
    expect(mail).toMatchObject({ to: [outside], subject: "Confirm forwarding to this mailbox" });
    const link = mail.text.match(/https?:\/\/\S+\/destinations\/verify\?token=\S+/)![0].replace(/^https?:\/\/[^/]+/, SITE!);
    const tokenVal = new URL(link).searchParams.get("token")!;
    expect((await fetch(link)).status).toBe(200);
    expect((await client.query(api.aliases.destinations, { sessionToken: token })).find((d) => d.email === outside)).toMatchObject({ verified: false });
    expect((await fetch(`${SITE}/destinations/verify`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(tokenVal)}` })).status).toBe(200);
    expect((await fetch(`${SITE}/destinations/verify`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(tokenVal)}` })).status).toBe(400); // one use only
    expect((await client.query(api.aliases.destinations, { sessionToken: token })).find((d) => d.email === outside)).toMatchObject({ verified: true });
  });

  it("forwards through a reverse alias, and replies from outside go out from the alias", async () => {
    const dest = (await client.query(api.aliases.destinations, { sessionToken: token })).find((d) => d.email === outside)!;
    const shop = await client.mutation(api.aliases.create, { sessionToken: token, local: "shop", label: "Lumen Coffee", forwardTo: [dest.id as Id<"forwardDestinations">] });
    const before = fake.sent.length;
    const outcome = await receive({
      from: "orders@lumen.test",
      to: [shop.address],
      subject: "Receipt 10442",
      text: "Thanks for your order.",
      headers: { from: "Lumen Coffee <orders@lumen.test>" },
      attachments: [{ id: "r1", filename: "receipt.pdf", content_type: "application/pdf", content_disposition: "attachment", body: "PDF" }],
    });
    expect(outcome).toBe("forwarded");
    const fwd = sentSince(before)[0];
    expect(fwd.to).toEqual([outside]);
    const reverse = fwd.reply_to![0];
    expect(reverse).toMatch(new RegExp(`^rv\\.[a-z2-9]{12}@${relay.replace(/\./g, "\\.")}$`));
    expect(fwd.from).toBe(`Lumen Coffee via shop <${reverse}>`);
    expect(fwd.headers!["X-EchoMail-Alias"]).toBe(shop.address);
    expect(fwd.attachments).toEqual([{ filename: "receipt.pdf", content: Buffer.from("PDF").toString("base64"), content_type: "application/pdf" }]);
    expect((await client.query(api.mail.search, { sessionToken: token, q: "Receipt 10442 in:all" })).results).toHaveLength(0); // not kept: delivers outside only

    const before2 = fake.sent.length;
    expect(await receive({ from: outside, to: [reverse], subject: "Re: Receipt 10442", text: `Can I change the grind?\n\n-- \nMia (${outside})`, authentication: { dmarc: "pass" } })).toBe("relayed");
    const back = sentSince(before2)[0];
    expect(back).toMatchObject({ from: shop.address, to: ["Lumen Coffee <orders@lumen.test>"], subject: "Re: Receipt 10442" });
    expect(back.text).not.toContain(outside);
    expect(back.text).toContain(shop.address);
    expect(back.headers!["In-Reply-To"]).toBe(`<p3-${n - 1}-${sfx}@x.test>`);
    // Only the confirmed mailbox with passing auth may use the reverse alias.
    expect(await receive({ from: outside, to: [reverse], subject: "spoof dmarc fail", authentication: { dmarc: "fail" } })).toBe("blocked");
    expect(await receive({ from: "stranger@else.test", to: [reverse], subject: "spoof", authentication: { dmarc: "pass" } })).toBe("blocked");
    expect(await aliasBy(shop.address)).toMatchObject({ forwarded: 1, replied: 1, quota: 1 + 2 + 2 });

    // One-click disable link in the forwarded footer shows confirm on GET and turns the alias off on POST.
    const disableLink = fwd.text.match(/https?:\/\/\S+\/aliases\/disable\?token=\S+/)?.[0];
    if (disableLink) {
      const localUrl = disableLink.replace(/^https?:\/\/[^/]+/, SITE!);
      const tok = new URL(localUrl).searchParams.get("token")!;
      expect((await fetch(localUrl)).status).toBe(200);
      expect((await aliasBy(shop.address))!.on).toBe(true);
      expect((await fetch(`${SITE}/aliases/disable`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(tok)}` })).status).toBe(200);
      expect((await aliasBy(shop.address))!.on).toBe(false);
    }
  });

  it("catch-all makes aliases on first mail; deleted aliases stay blocked; off drops", async () => {
    expect(await receive({ from: "hi@newsite.test", to: [`newsite@${relay}`], subject: "Welcome" })).toBe("dropped");
    await client.mutation(api.aliases.setDomainOptions, { sessionToken: token, domainId: relayId, catchAll: true });
    expect(await receive({ from: "hi@newsite.test", to: [`newsite@${relay}`], subject: "Welcome again" })).toBe("stored");
    const made = (await aliasBy(`newsite@${relay}`))!;
    expect(made).toMatchObject({ kind: "catchall", label: "Newsite", toAddress: me, received: 1 });

    await client.mutation(api.aliases.remove, { sessionToken: token, id: made.id });
    expect(await aliasBy(`newsite@${relay}`)).toBeUndefined();
    expect(await receive({ from: "hi@newsite.test", to: [`newsite@${relay}`], subject: "Come back" })).toBe("blocked");
    await expect(client.mutation(api.aliases.create, { sessionToken: token, local: "newsite", label: "again" })).rejects.toThrow(/taken/);

    await client.mutation(api.aliases.setDomainOptions, { sessionToken: token, domainId: relayId, catchAll: false });
    expect(await receive({ from: "x@y.test", to: [`other@${relay}`], subject: "Hello?" })).toBe("dropped");
    // Real inboxes always win over catch-all.
    expect(await receive({ from: "x@y.test", to: [me], subject: "Normal mail" })).toBe("stored");
  });
});
