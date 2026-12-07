// A fake Resend API on 127.0.0.1 for the live suites.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeAttachment = { id: string; filename: string; content_type: string; content_disposition: string; content_id?: string; body: string };
export type Inbound = {
  id: string;
  to: string[];
  from: string;
  subject: string;
  html?: string;
  text?: string;
  headers: Record<string, string>;
  message_id: string;
  attachments?: FakeAttachment[];
  authentication?: { spf: string; dkim: string; dmarc: string };
  cc?: string[];
  created_at?: string;
};

/** Mail sent through the account, for GET /emails (history fetches). */
export type Outbound = { id: string; from: string; to: string[]; cc?: string[]; subject: string; html?: string; text?: string; created_at: string; message_id?: string; headers?: Record<string, string> };

export type Fake = {
  base: string;
  inbound: Map<string, Inbound>;
  sent: Record<string, unknown>[];
  webhookCalls: string[];
  /** Received mail Resend lists (ids, newest first). Kept apart from `inbound` so the reconcile cron sees nothing unless a suite asks. */
  listed: string[];
  /** Sent mail Resend lists, newest first. */
  outbox: Outbound[];
  /** Paths that answer 429 once (Retry-After: 1), then work. */
  limitOnce: Set<string>;
  /** List calls made, by path. */
  listCalls: string[];
  close(): void;
};

function page<T extends { id: string }>(all: T[], url: URL): { object: "list"; has_more: boolean; data: T[] } {
  const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 20));
  const after = url.searchParams.get("after");
  const from = after ? all.findIndex((x) => x.id === after) + 1 : 0;
  const data = all.slice(from, from + limit);
  return { object: "list", has_more: from + limit < all.length, data };
}

export function startFakeResend(tag: string): Promise<Fake> {
  const inbound = new Map<string, Inbound>();
  const sent: Record<string, unknown>[] = [];
  const webhookCalls: string[] = [];
  const listed: string[] = [];
  const outbox: Outbound[] = [];
  const limitOnce = new Set<string>();
  const listCalls: string[] = [];
  let base = "";
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let m: RegExpMatchArray | null;
      if (limitOnce.delete(url.pathname)) return res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" }).end(JSON.stringify({ name: "rate_limit_exceeded", message: "Too many requests" }));
      if (req.method === "GET" && url.pathname === "/emails/receiving" && listed.length) {
        listCalls.push(url.pathname);
        const all = listed.map((id) => inbound.get(id)!).map((e) => ({ id: e.id, to: e.to, cc: e.cc ?? [], bcc: [], from: e.from, subject: e.subject, created_at: e.created_at ?? new Date().toISOString(), message_id: e.message_id }));
        return json(200, page(all, url));
      }
      if (req.method === "GET" && url.pathname === "/emails") {
        listCalls.push(url.pathname);
        return json(200, page(outbox.map(({ html: _h, text: _t, headers: _x, ...e }) => e), url));
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/emails\/([^/]+)$/)) && m[1] !== "receiving") {
        const e = outbox.find((x) => x.id === m![1]);
        return e ? json(200, { object: "email", cc: [], bcc: [], reply_to: [], ...e }) : json(404, { name: "not_found", message: "Email not found" });
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/emails\/receiving\/([^/]+)$/))) {
        const e = inbound.get(m[1]);
        if (!e) return json(404, { name: "not_found", message: "Email not found" });
        const { attachments, authentication, ...rest } = e;
        return json(200, {
          object: "email",
          created_at: new Date().toISOString(),
          ...rest,
          cc: rest.cc ?? [],
          bcc: [],
          reply_to: [],
          authentication: authentication ?? { spf: "pass", dkim: "pass", dmarc: "pass" },
          attachments: (attachments ?? []).map(({ body, ...a }) => ({ ...a, size: body.length })),
        });
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/emails\/receiving\/([^/]+)\/attachments$/))) {
        const e = inbound.get(m[1]);
        return json(200, {
          object: "list",
          has_more: false,
          data: (e?.attachments ?? []).map(({ body, ...a }) => ({ ...a, size: body.length, download_url: `${base}/files/${m![1]}/${a.id}`, expires_at: new Date(Date.now() + 3600_000).toISOString() })),
        });
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/files\/([^/]+)\/([^/]+)$/))) {
        const a = inbound.get(m[1])?.attachments?.find((x) => x.id === m![2]);
        return a ? res.writeHead(200, { "Content-Type": a.content_type }).end(Buffer.from(a.body)) : json(404, {});
      }
      if (req.method === "POST" && url.pathname === "/emails") {
        sent.push(JSON.parse(raw) as Record<string, unknown>);
        return json(200, { id: `sent_${sent.length}_${tag}` });
      }
      if (req.method === "POST" && url.pathname === "/emails/batch") {
        const emails = JSON.parse(raw) as Record<string, unknown>[];
        const ids = emails.map((e) => (sent.push(e), `sent_${sent.length}_${tag}`));
        return json(200, { data: ids.map((id) => ({ id })) });
      }
      if ((req.method === "PATCH" || req.method === "DELETE") && /^\/webhooks\/[^/]+$/.test(url.pathname)) {
        webhookCalls.push(`${req.method} ${url.pathname}`);
        return json(200, { object: "webhook", id: url.pathname.split("/").pop() });
      }
      if (req.method === "GET" && url.pathname === "/emails/receiving") return json(200, { object: "list", has_more: false, data: [] });
      return json(404, { name: "not_found", message: `${req.method} ${url.pathname}` });
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve({ base, inbound, sent, webhookCalls, listed, outbox, limitOnce, listCalls, close: () => server.close() });
    }),
  );
}
