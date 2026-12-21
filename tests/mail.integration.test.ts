// Phase 1 end to end: a fake Resend API on 127.0.0.1, a live local Convex deployment.
// Webhook → fetch → store files → thread → search → reply / forward → send → trash purge.
// Run: CONVEX_TEST_URL=http://127.0.0.1:3210 CONVEX_TEST_SITE=http://127.0.0.1:3211 TEST_ENCRYPTION_KEY=<base64> pnpm test tests/
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ConvexHttpClient } from "convex/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { encrypt, type Keyring } from "../convex/lib/crypto";
import { hashSecret } from "../convex/lib/password";

const URL_ = process.env.CONVEX_TEST_URL;
const SITE = process.env.CONVEX_TEST_SITE;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && SITE && KEY ? describe : describe.skip;

const suffix = randomBytes(4).toString("hex");
const domain = `halcyon-${suffix}.test`;
const me = `me@${domain}`;
const ring = (): Keyring => ({ current: 1, keys: { "1": KEY! } });

function convex(args: string[]): string {
  return execFileSync("pnpm", ["exec", "convex", ...args], { env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" }, encoding: "utf8" });
}
const convexRun = (fn: string, a: unknown) => convex(["run", fn, JSON.stringify(a)]);

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v).slice(0, 400)}`);
    await new Promise((r) => setTimeout(r, 250));
    v = await fn();
  }
  return v;
}

// ---------- the fake Resend ----------
type Inbound = { id: string; to: string[]; from: string; subject: string; html?: string; text?: string; headers: Record<string, string>; message_id: string; attachments?: { id: string; filename: string; content_type: string; content_disposition: string; content_id?: string; body: string }[] };
const inbound = new Map<string, Inbound>();
const sent: Record<string, unknown>[] = [];
let base = "";

function fakeResend(): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let m: RegExpMatchArray | null;
      if (req.method === "GET" && (m = url.pathname.match(/^\/emails\/receiving\/([^/]+)$/))) {
        const e = inbound.get(m[1]);
        if (!e) return json(404, { name: "not_found", message: "Email not found" });
        const { attachments, ...rest } = e;
        return json(200, { object: "email", ...rest, created_at: new Date().toISOString(), cc: [], bcc: [], reply_to: [], authentication: { spf: "pass", dkim: "pass", dmarc: "pass" }, attachments: (attachments ?? []).map(({ body: _b, ...a }) => ({ ...a, size: _b.length })) });
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/emails\/receiving\/([^/]+)\/attachments$/))) {
        const e = inbound.get(m[1]);
        return json(200, { object: "list", has_more: false, data: (e?.attachments ?? []).map(({ body, ...a }) => ({ ...a, size: body.length, download_url: `${base}/files/${m![1]}/${a.id}`, expires_at: new Date(Date.now() + 3600_000).toISOString() })) });
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/files\/([^/]+)\/([^/]+)$/))) {
        const a = inbound.get(m[1])?.attachments?.find((x) => x.id === m![2]);
        return a ? res.writeHead(200, { "Content-Type": a.content_type }).end(Buffer.from(a.body)) : json(404, {});
      }
      if (req.method === "POST" && url.pathname === "/emails") {
        sent.push(JSON.parse(raw) as Record<string, unknown>);
        return json(200, { id: `sent_${sent.length}_${suffix}` });
      }
      if (req.method === "GET" && url.pathname === "/emails/receiving") return json(200, { object: "list", has_more: false, data: [] });
      return json(404, { name: "not_found", message: `${req.method} ${url.pathname}` });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

run("Phase 1 mail on a live deployment", () => {
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  let server: Server;
  let token = "";
  let routeId = "";
  let secret = "";
  let userId = "" as Id<"users">;
  let svix = 0;

  const deliver = async (type: string, data: Record<string, unknown>) => {
    const body = JSON.stringify({ type, created_at: new Date().toISOString(), data });
    const id = `msg_${suffix}_${++svix}`;
    const ts = Math.floor(Date.now() / 1000);
    const sig = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;
    const r = await fetch(`${SITE}/webhooks/resend/${routeId}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } });
    expect(r.status).toBe(200);
  };
  const receive = async (e: Inbound) => {
    inbound.set(e.id, e);
    await deliver("email.received", { email_id: e.id, from: e.from, to: e.to, subject: e.subject, message_id: e.message_id });
  };
  const list = (box: "inbox" | "archive" | "trash" | "starred" | "sent") =>
    client.query(api.mail.listThreads, { sessionToken: token, box, paginationOpts: { numItems: 50, cursor: null } });
  const threadOf = (threadId: Id<"threads">) => client.query(api.mail.thread, { sessionToken: token, threadId });

  beforeAll(async () => {
    server = await fakeResend();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    convex(["env", "set", "RESEND_API_BASE", base]);

    const username = `mia-${suffix}`;
    const password = `mia-pw-${suffix}`;
    secret = "whsec_" + randomBytes(24).toString("base64");
    routeId = `route-mail-${suffix}`;
    const out = convexRun("users:createUser", {
      username,
      passwordHash: await hashSecret(password),
      recoveryHashes: [],
      connection: {
        kind: "apiKey",
        credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: ["re", "fake", suffix].join("_") }), ring()),
        webhookId: `wh_mail_${suffix}`,
        routeId,
        webhookSecret: await encrypt(JSON.stringify(secret), ring()),
      },
    });
    userId = JSON.parse(out).userId;
    const s = await client.action(api.account.signIn, { username, password, device: "integration test" });
    if (!s.ok) throw new Error(s.error);
    token = s.sessionToken;
    const verified = (record: string, type: string) => ({ record, name: domain, type, value: "x", status: "verified" });
    convexRun("domains:upsert", {
      userId,
      domain: { id: `dom_${suffix}`, name: domain, status: "verified", region: "us-east-1", sending: true, receiving: true, records: [verified("DKIM", "TXT"), verified("Receiving MX", "MX")] },
    });
  }, 120_000);

  afterAll(() => {
    server?.close();
    convex(["env", "remove", "RESEND_API_BASE"]);
  });

  it("creates an inbox on a verified domain and refuses bad local parts", async () => {
    const [d] = await client.query(api.domains.list, { sessionToken: token });
    expect(d).toMatchObject({ name: domain, unlocked: true, canReceive: true, canSend: true });
    await expect(client.mutation(api.domains.createAddress, { sessionToken: token, domainId: d.id, localPart: "a..b" })).rejects.toThrow(/letters, numbers/);
    await client.mutation(api.domains.createAddress, { sessionToken: token, domainId: d.id, localPart: "Me", displayName: "Mia" });
    await expect(client.mutation(api.domains.createAddress, { sessionToken: token, domainId: d.id, localPart: "me" })).rejects.toThrow(/already exists/);
    expect((await client.query(api.domains.addresses, { sessionToken: token })).map((a) => a.address)).toEqual([me]);
  });

  let threadId: Id<"threads">;
  const rootId = `<root-${suffix}@northwind.studio>`;

  it("receives mail: stores files, moves inline images out of the HTML, threads and counts", async () => {
    await receive({
      id: `em_1_${suffix}`,
      from: "maya@northwind.studio",
      to: [me],
      subject: "Q1 launch plan",
      message_id: rootId,
      text: "Hi Mia,\nTwo open questions about the launch.",
      html: `<p>Hi Mia,</p><p>Two open questions about the launch.</p><img src="cid:logo"><img src="data:image/png;base64,iVBORw0KGgo=">`,
      headers: { from: "Maya Chen <maya@northwind.studio>", to: `Mia <${me}>`, date: new Date().toUTCString() },
      attachments: [
        { id: "a1", filename: "plan.pdf", content_type: "application/pdf", content_disposition: "attachment", body: "PDFDATA" },
        { id: "a2", filename: "logo.png", content_type: "image/png", content_disposition: "inline", content_id: "logo", body: "PNGDATA" },
      ],
    });
    const inbox = await waitFor(() => list("inbox"), (l) => l.page.length === 1);
    threadId = inbox.page[0].id;
    expect(inbox.page[0]).toMatchObject({ subject: "Q1 launch plan", unread: true, attachmentCount: 1, kind: "person", participants: [{ name: "Maya Chen", address: "maya@northwind.studio" }] });
    const counts = await client.query(api.mail.counts, { sessionToken: token });
    expect(counts?.inbox).toBe(1);

    const t = await threadOf(threadId);
    const m = t!.messages[0];
    expect(m.html).toContain("cid:echo-inline-1");
    expect(m.html).not.toContain("data:image");
    expect(m.auth).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass" });
    expect(m.attachments.map((a) => [a.filename, a.inline, a.status])).toEqual([
      ["plan.pdf", false, "stored"],
      ["logo.png", true, "stored"],
      ["echo-inline-1.png", true, "stored"],
    ]);
    const pdf = m.attachments[0];
    const signed = await client.action(api.files.signedUrls, { sessionToken: token, attachmentIds: [pdf.id] });
    if (!signed.ok) throw new Error(signed.error);
    expect(await (await fetch(signed.urls[pdf.id])).text()).toBe("PDFDATA");
  });

  it("gives several threads at once, the same as one at a time", async () => {
    const one = await client.query(api.mail.threadMeta, { sessionToken: token, threadId });
    const many = await client.query(api.mail.threadMetaMany, { sessionToken: token, threadIds: [threadId, threadId] });
    expect(many).toEqual([one]);
    expect(await client.query(api.mail.threadMetaMany, { sessionToken: "nobody", threadIds: [threadId] })).toBeNull();
    expect(await client.query(api.files.edgeAccess, { sessionToken: "nobody" })).toBeNull();
    expect(await client.query(api.files.edgeAccess, { sessionToken: token })).toEqual({ origin: null, imagePass: null });
  });

  it("stores a redelivered email once and drops mail for unknown addresses", async () => {
    await deliver("email.received", { email_id: `em_1_${suffix}` });
    await receive({ id: `em_x_${suffix}`, from: "spam@x.io", to: [`nobody@${domain}`], subject: "hi", message_id: `<x-${suffix}@x.io>`, text: "hi", headers: {} });
    await waitFor(async () => convexRun("mail:seen", { resendId: `em_x_${suffix}` }), (o) => o.includes("dropped"));
    const t = await threadOf(threadId);
    expect(t!.messages).toHaveLength(1);
    expect((await list("inbox")).page).toHaveLength(1);
  });

  it("brings an archived thread back when a reply arrives, threading by headers and by subject", async () => {
    await client.mutation(api.mail.move, { sessionToken: token, threadIds: [threadId], folder: "archive" });
    expect((await list("inbox")).page).toHaveLength(0);
    await receive({
      id: `em_2_${suffix}`,
      from: "dan@northwind.studio",
      to: [me],
      subject: "Re: Q1 launch plan",
      message_id: `<r2-${suffix}@northwind.studio>`,
      text: "Agreed.",
      headers: { "in-reply-to": rootId, references: rootId },
    });
    const back = await waitFor(() => list("inbox"), (l) => l.page.length === 1 && l.page[0].messageCount === 2);
    expect(back.page[0]).toMatchObject({ id: threadId, folder: "inbox", unread: true });

    // No headers, same subject and people, a few minutes later: same conversation.
    await receive({ id: `em_3_${suffix}`, from: "maya@northwind.studio", to: [me], subject: "RE: Q1 launch plan", message_id: `<r3-${suffix}@northwind.studio>`, text: "One more thing.", headers: {} });
    await waitFor(() => threadOf(threadId), (t) => t?.messages.length === 3);
  });

  it("searches words and operators", async () => {
    const q = (s: string) => client.query(api.mail.search, { sessionToken: token, q: s });
    await waitFor(() => q("launch"), (r) => r.results.length === 1);
    expect((await q("from:maya has:attachment")).results.map((r) => r.id)).toEqual([threadId]);
    expect((await q("from:nobody")).results).toHaveLength(0);
    expect((await q("in:trash launch")).results).toHaveLength(0);
    expect((await q("before:soon")).errors[0]).toMatch(/isn't a date/);
  });

  it("replies with threading headers from the receiving address, then shows it under Sent", async () => {
    const t = await threadOf(threadId);
    const last = t!.messages[t!.messages.length - 1];
    const draftId = await client.mutation(api.drafts.start, { sessionToken: token, mode: "reply", messageId: last.id });
    const draft = await client.query(api.drafts.get, { sessionToken: token, draftId });
    expect(draft).toMatchObject({ to: "maya@northwind.studio", subject: "RE: Q1 launch plan" });
    expect(draft!.body).toContain("> One more thing.");
    await client.mutation(api.drafts.save, { sessionToken: token, draftId, body: `Sounds good.${draft!.body}` });
    const r = await client.action(api.sendActions.send, { sessionToken: token, draftId });
    expect(r).toEqual({ ok: true, threadId });

    const out = sent[sent.length - 1] as { from: string; to: string[]; headers: Record<string, string>; text: string; subject: string };
    expect(out.from).toBe(`Mia <${me}>`);
    expect(out.to).toEqual(["maya@northwind.studio"]);
    expect(out.headers["In-Reply-To"]).toBe(`<r3-${suffix}@northwind.studio>`);
    expect(out.headers["References"]).toContain(`<r3-${suffix}@northwind.studio>`);
    expect(out.headers["Message-ID"]).toMatch(new RegExp(`^<[0-9a-f-]{36}@${domain.replace(/\./g, "\\.")}>$`));
    expect(await client.query(api.drafts.get, { sessionToken: token, draftId })).toBeNull();

    const sentBox = await list("sent");
    expect(sentBox.page.map((x) => x.id)).toContain(threadId);
    const after = await threadOf(threadId);
    expect(after!.messages.at(-1)).toMatchObject({ direction: "out", text: expect.stringContaining("Sounds good.") });
  });

  it("forwards with the original attachment and refuses to send without recipients", async () => {
    const t = await threadOf(threadId);
    const draftId = await client.mutation(api.drafts.start, { sessionToken: token, mode: "forward", messageId: t!.messages[0].id });
    const empty = await client.action(api.sendActions.send, { sessionToken: token, draftId });
    expect(empty).toEqual({ ok: false, error: "Add at least one recipient." });
    await client.mutation(api.drafts.save, { sessionToken: token, draftId, to: "priya@x.io" });
    const r = await client.action(api.sendActions.send, { sessionToken: token, draftId });
    expect(r.ok).toBe(true);
    const out = sent[sent.length - 1] as { subject: string; attachments: { filename: string; content: string }[]; text: string };
    expect(out.subject).toBe("Fwd: Q1 launch plan");
    expect(out.attachments).toEqual([{ filename: "plan.pdf", content: Buffer.from("PDFDATA").toString("base64"), content_type: "application/pdf" }]);
    expect(out.text).toContain("---------- Forwarded message ---------");
  });

  it("applies domain.updated webhooks live", async () => {
    await deliver("domain.updated", {
      id: `dom_${suffix}`,
      name: domain,
      status: "partially_failed",
      region: "us-east-1",
      capabilities: { sending: "enabled", receiving: "enabled" },
      records: [
        { record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=x", status: "failed", ttl: "Auto" },
        { record: "Receiving MX", name: domain, type: "MX", value: "inbound-smtp.us-east-1.amazonaws.com", priority: 10, status: "verified", ttl: "Auto" },
      ],
    });
    const [d] = await waitFor(() => client.query(api.domains.list, { sessionToken: token }), (l) => l[0]?.status === "partially_failed");
    expect(d).toMatchObject({ canSend: false, canReceive: true });
  });

  it("purges trash after 30 days, files included", async () => {
    await client.mutation(api.mail.move, { sessionToken: token, threadIds: [threadId], folder: "trash" });
    expect((await list("trash")).page.map((x) => x.id)).toEqual([threadId]);
    convexRun("mail:purgeOldTrash", { now: Date.now() + 29 * 86_400_000 });
    expect(await threadOf(threadId)).not.toBeNull();
    convexRun("mail:purgeOldTrash", { now: Date.now() + 31 * 86_400_000 });
    expect(await threadOf(threadId)).toBeNull();
    expect((await client.query(api.mail.search, { sessionToken: token, q: "launch" })).results).toHaveLength(0);
  });

  it("never shows one user's mail to another session", async () => {
    await expect(client.mutation(api.mail.move, { sessionToken: "nope", threadIds: [], folder: "inbox" })).rejects.toThrow(/signed out/);
    expect((await client.query(api.mail.listThreads, { sessionToken: "nope", box: "inbox", paginationOpts: { numItems: 5, cursor: null } })).page).toEqual([]);
  });
});
