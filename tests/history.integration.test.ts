// Earlier mail from Resend, end to end on a live local deployment with a fake Resend:
// mail dropped before the inbox existed, mail from before EchoMail, Cc/case matching, sent mail threading with
// replies, attachments, a 429 mid-scan, re-runs finding nothing new, and live delivery not doubling anything.
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { afterAll, beforeAll, expect, it, describe } from "vitest";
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
const domain = `hist-${sfx}.test`;
const hello = `hello@${domain}`;

const convex = (args: string[]) => execFileSync("pnpm", ["exec", "convex", ...args], { env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8" });
const convexRun = (fn: string, a: unknown) => convex(["run", fn, JSON.stringify(a)]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v).slice(0, 600)}`);
    await sleep(300);
    v = await fn();
  }
  return v;
}
const day = 24 * 3600_000;
const iso = (ago: number) => new Date(Date.now() - ago).toISOString();

run("Resend history on a live deployment", () => {
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  let fake: Fake;
  let token = "";
  let routeId = "";
  let secret = "";
  let domainId = "" as Id<"domains">;
  let userId = "" as Id<"users">;
  let svix = 0;

  const deliver = async (emailId: string) => {
    const body = JSON.stringify({ type: "email.received", created_at: new Date().toISOString(), data: { email_id: emailId } });
    const id = `msg_hist_${sfx}_${++svix}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
    expect((await fetch(`${SITE}/webhooks/resend/${routeId}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } })).status).toBe(200);
  };
  const seen = async (id: string) => (JSON.parse(convexRun("mail:seen", { resendId: id }) || "null") as string | null) ?? null;
  const latest = async () => (await client.query(api.history.latest, { sessionToken: token })).find((r) => r.address === hello);
  const box = (b: "inbox" | "sent") => client.query(api.mail.listThreads, { sessionToken: token, box: b, paginationOpts: { numItems: 100, cursor: null } });
  const received = (id: string, o: Partial<Inbound> & { subject: string; daysAgo: number }): Inbound => {
    const e: Inbound = {
      id,
      from: o.from ?? `Maya <maya-${sfx}@northwind.test>`,
      to: o.to ?? [hello],
      cc: o.cc,
      subject: o.subject,
      text: o.text ?? `${o.subject} body`,
      headers: { date: new Date(Date.now() - o.daysAgo * day).toUTCString(), ...(o.headers ?? {}) },
      message_id: o.message_id ?? `<${id}@northwind.test>`,
      created_at: iso(o.daysAgo * day),
      attachments: o.attachments,
    };
    fake.inbound.set(id, e);
    return e;
  };

  beforeAll(async () => {
    fake = await startFakeResend(sfx);
    convex(["env", "set", "RESEND_API_BASE", fake.base]);
    const ring: Keyring = { current: 1, keys: { "1": KEY! } };
    const username = `hist-${sfx}`;
    const password = randomBytes(18).toString("base64url"); // throwaway, local test deployment only
    secret = "whsec_" + randomBytes(24).toString("base64");
    routeId = `route-hist-${sfx}`;
    userId = JSON.parse(
      convexRun("users:createUser", {
        username,
        passwordHash: await hashSecret(password),
        recoveryHashes: [],
        connection: {
          kind: "apiKey",
          credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "fake", sfx].join("_") }), ring),
          webhookId: `wh_hist_${sfx}`,
          routeId,
          webhookSecret: await encrypt(JSON.stringify(secret), ring),
        },
      }),
    ).userId as Id<"users">;
    const s = await client.action(api.account.signIn, { username, password, device: "history test" });
    if (!s.ok) throw new Error(s.error);
    token = s.sessionToken;
    const verified = (record: string, type: string) => ({ record, name: domain, type, value: "x", status: "verified" });
    convexRun("domains:upsert", {
      userId,
      domain: { id: `dom_hist_${sfx}`, name: domain, status: "verified", region: "us-east-1", sending: true, receiving: true, records: [verified("DKIM", "TXT"), verified("Receiving MX", "MX")] },
    });
    domainId = (await client.query(api.domains.list, { sessionToken: token }))[0].id;
  }, 180_000);

  afterAll(() => {
    fake?.close();
    convex(["env", "remove", "RESEND_API_BASE"]);
  });

  it("brings over received and sent mail when the address is added, threaded, read, and without doubles", async () => {
    // Arrived while hello@ didn't exist in EchoMail: live ingest dropped it.
    received(`em_h_dropped_${sfx}`, { subject: `Dropped earlier ${sfx}`, daysAgo: 2 });
    await deliver(`em_h_dropped_${sfx}`);
    await waitFor(() => seen(`em_h_dropped_${sfx}`), (o) => o === "dropped");

    // From before EchoMail: an invoice with a file, a Cc in another case, mail for someone else.
    received(`em_h_q_${sfx}`, { subject: `Q1 plan ${sfx}`, daysAgo: 20, message_id: `<q1-${sfx}@northwind.test>` });
    received(`em_h_inv_${sfx}`, {
      subject: `Invoice ${sfx}`,
      daysAgo: 10,
      attachments: [{ id: "att1", filename: "invoice.pdf", content_type: "application/pdf", content_disposition: "attachment", body: "%PDF-1.4 fake" }],
    });
    received(`em_h_cc_${sfx}`, { subject: `Cc'd ${sfx}`, daysAgo: 5, to: [`team@${domain}`], cc: [`Hello@${domain.toUpperCase()}`] });
    received(`em_h_other_${sfx}`, { subject: `Not mine ${sfx}`, daysAgo: 4, to: [`billing@${domain}`] });
    // Newest first, as Resend lists them. 101 newer emails for another address fill the first page (100), so
    // everything for hello@ is on page two: the scan has to follow the cursor.
    for (let i = 0; i < 101; i++) {
      received(`em_h_fill_${i}_${sfx}`, { subject: `Filler ${i}`, daysAgo: 0.01, to: [`billing@${domain}`] });
      fake.listed.push(`em_h_fill_${i}_${sfx}`);
    }
    fake.listed.push(`em_h_dropped_${sfx}`, `em_h_other_${sfx}`, `em_h_cc_${sfx}`, `em_h_inv_${sfx}`, `em_h_q_${sfx}`);
    const listsBefore = fake.listCalls.filter((p) => p === "/emails/receiving").length;

    // Sent from hello@ through Resend: a reply to the Q1 plan (threads with it), and mail from another sender.
    fake.outbox.push(
      { id: `sent_h_reply_${sfx}`, from: `Alex <${hello}>`, to: [`maya-${sfx}@northwind.test`], subject: `Re: Q1 plan ${sfx}`, text: "Looks good.", created_at: iso(19 * day), headers: { "in-reply-to": `<q1-${sfx}@northwind.test>` } },
      { id: `sent_h_other_${sfx}`, from: `noreply@${domain}`, to: [`someone@x.test`], subject: `Receipt ${sfx}`, text: "Thanks", created_at: iso(3 * day) },
    );
    fake.limitOnce.add("/emails"); // Resend rate limits the sent scan once: the run waits and carries on

    const addressId = await client.mutation(api.domains.createAddress, { sessionToken: token, domainId, localPart: "hello" });
    const done = await waitFor(latest, (r) => !!r && (r.status === "done" || r.status === "failed"), 90_000);
    expect(done).toMatchObject({ status: "done", trigger: "auto", addressId, found: 5, failed: 0, received: 4, sent: 1, error: null });
    expect(done!.imported + done!.duplicates).toBe(5);
    expect(done!.scanned).toBeGreaterThanOrEqual(106 + 2); // both received pages and the sent page
    expect(fake.listCalls.filter((p) => p === "/emails/receiving").length - listsBefore).toBeGreaterThanOrEqual(2);

    const inbox = (await box("inbox")).page;
    const subjects = inbox.map((t) => t.subject);
    for (const s of [`Dropped earlier ${sfx}`, `Invoice ${sfx}`, `Cc'd ${sfx}`, `Q1 plan ${sfx}`]) expect(subjects).toContain(s);
    expect(subjects).not.toContain(`Not mine ${sfx}`);
    expect(inbox.filter((t) => t.subject.includes(sfx)).every((t) => !t.unread)).toBe(true);

    // The reply threads with what it answers; the attachment came with the invoice.
    const q1 = inbox.find((t) => t.subject === `Q1 plan ${sfx}`)!;
    expect(q1.messageCount).toBe(2);
    const inv = inbox.find((t) => t.subject === `Invoice ${sfx}`)!;
    const thread = await client.query(api.mail.thread, { sessionToken: token, threadId: inv.id });
    expect(thread!.messages[0].attachments.map((a: { filename: string }) => a.filename)).toEqual(["invoice.pdf"]);

    // Live ingest and the reconcile cron skip what history brought in: ingest it again, synchronously.
    expect(await seen(`em_h_dropped_${sfx}`)).toMatch(/^history /);
    const conn = JSON.parse(convexRun("users:connectionByUser", { userId })) as { _id: string };
    const outcome = JSON.parse(convexRun("ingest:received", { connectionId: conn._id, emailId: `em_h_inv_${sfx}` })) as string;
    expect(outcome).toBe("history imported");
    expect((await box("inbox")).page.filter((t) => t.subject === `Invoice ${sfx}`)).toHaveLength(1);
  }, 180_000);

  it("fetching again finds nothing new and the items are cleared", async () => {
    const before = await latest();
    const addressId = before!.addressId;
    await client.mutation(api.history.start, { sessionToken: token, addressId });
    const again = await waitFor(latest, (r) => !!r && r.id !== before!.id && r.status === "done", 90_000);
    expect(again).toMatchObject({ trigger: "manual", found: 5, imported: 0, duplicates: 5 });
    await waitFor(async () => JSON.parse(convexRun("history:pending", { runId: again!.id, limit: 10 })) as unknown[], (p) => p.length === 0);
  }, 120_000);

  it("stops when asked and never starts for an address that's gone", async () => {
    const addressId = await client.mutation(api.domains.createAddress, { sessionToken: token, domainId, localPart: "later" });
    const r = await waitFor(async () => (await client.query(api.history.latest, { sessionToken: token })).find((x) => x.addressId === addressId), (x) => !!x);
    if (r!.status !== "done") {
      await client.mutation(api.history.cancel, { sessionToken: token, runId: r!.id });
      const c = await waitFor(async () => (await client.query(api.history.latest, { sessionToken: token })).find((x) => x.id === r!.id), (x) => x?.status === "cancelled" || x?.status === "done");
      expect(["cancelled", "done"]).toContain(c!.status);
    }
    await client.mutation(api.domains.removeAddress, { sessionToken: token, addressId });
    await expect(client.mutation(api.history.start, { sessionToken: token, addressId })).rejects.toThrow();
  }, 120_000);
});
