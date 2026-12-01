// Lists and broadcasts: CSV import, segments, personalization and the email a block layout becomes. Pure.
import { parseAddress } from "./mail";

// ---------------- CSV ----------------

/** RFC 4180 CSV (quotes, doubled quotes, newlines in quotes). Also accepts ; or tab when that's the separator. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  const sep = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === sep) row.push(cell), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) (row.push(cell), rows.push(row));
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export type ContactIn = { email: string; name?: string; fields: Record<string, string>; tags: string[] };

const EMAIL_COLS = ["email", "e-mail", "email address", "mail", "address"];
const NAME_COLS = ["name", "full name", "fullname"];
const FIRST_COLS = ["first name", "firstname", "first", "given name"];
const LAST_COLS = ["last name", "lastname", "last", "surname", "family name"];
const TAG_COLS = ["tags", "tag", "labels", "groups"];

/** A field key people can use in {{field.key}}: lowercase letters, digits and underscores. */
export function fieldKey(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
}

/** CSV rows → contacts. Recognizes email, name, first/last and tags columns; the rest become custom fields. */
export function contactsFromCsv(text: string): { contacts: ContactIn[]; skipped: number; columns: string[] } {
  const rows = parseCsv(text);
  if (!rows.length) return { contacts: [], skipped: 0, columns: [] };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const hasHeader = head.some((h) => EMAIL_COLS.includes(h));
  const cols = hasHeader ? head : rows[0].map((_, i) => (i === 0 ? "email" : i === 1 ? "name" : `column_${i + 1}`));
  const idx = (names: string[]) => cols.findIndex((c) => names.includes(c));
  const iEmail = idx(EMAIL_COLS);
  const iName = idx(NAME_COLS);
  const iFirst = idx(FIRST_COLS);
  const iLast = idx(LAST_COLS);
  const iTags = idx(TAG_COLS);
  const known = new Set([iEmail, iName, iFirst, iLast, iTags]);
  const contacts: ContactIn[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const r of rows.slice(hasHeader ? 1 : 0)) {
    const a = parseAddress((r[iEmail] ?? "").trim());
    if (!a || seen.has(a.address)) {
      skipped++;
      continue;
    }
    seen.add(a.address);
    const name = (iName >= 0 ? r[iName] : [iFirst >= 0 ? r[iFirst] : "", iLast >= 0 ? r[iLast] : ""].join(" ")).trim() || a.name;
    const fields: Record<string, string> = {};
    cols.forEach((c, i) => {
      if (known.has(i) || !r[i]?.trim()) return;
      const k = fieldKey(c);
      if (k) fields[k] = r[i].trim().slice(0, 500);
    });
    if (iFirst >= 0 && r[iFirst]?.trim()) fields.first_name = r[iFirst].trim();
    const tags = iTags >= 0 ? splitTags(r[iTags] ?? "") : [];
    contacts.push({ email: a.address, ...(name ? { name: name.slice(0, 120) } : {}), fields, tags });
  }
  return { contacts, skipped, columns: cols };
}

export function splitTags(s: string): string[] {
  return [...new Set(s.split(/[,;|]/).map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 30);
}

// ---------------- segments ----------------

export type Segment = { tags?: string[]; field?: { key: string; value: string }; engagement?: "opened" | "clicked" | "notOpened" };
export type SegmentContact = { status: string; tags: string[]; fields: Record<string, string>; opens: number; clicks: number };

/** Every condition must hold. Only subscribed contacts are ever sent to. */
export function matchesSegment(c: SegmentContact, s: Segment | undefined): boolean {
  if (c.status !== "subscribed") return false;
  if (!s) return true;
  if (s.tags?.length && !s.tags.every((t) => c.tags.includes(t.toLowerCase()))) return false;
  if (s.field?.key) {
    const v = (c.fields[fieldKey(s.field.key)] ?? "").toLowerCase();
    if (s.field.value ? v !== s.field.value.trim().toLowerCase() : !v) return false;
  }
  if (s.engagement === "opened" && c.opens === 0) return false;
  if (s.engagement === "clicked" && c.clicks === 0) return false;
  if (s.engagement === "notOpened" && c.opens > 0) return false;
  return true;
}

export function segmentLabel(s: Segment | undefined): string {
  const parts: string[] = [];
  if (s?.tags?.length) parts.push(`tagged ${s.tags.join(" + ")}`);
  if (s?.field?.key) parts.push(s.field.value ? `${s.field.key} is ${s.field.value}` : `has ${s.field.key}`);
  if (s?.engagement === "opened") parts.push("opened before");
  if (s?.engagement === "clicked") parts.push("clicked before");
  if (s?.engagement === "notOpened") parts.push("never opened");
  return parts.length ? parts.join(", ") : "everyone subscribed";
}

// ---------------- personalization ----------------

export type Vars = { email: string; name?: string; fields?: Record<string, string> };

/** {{firstName}}, {{name}}, {{email}}, {{field.company}}, with a fallback: {{firstName|there}}. */
export function personalize(s: string, v: Vars): string {
  const first = v.fields?.first_name || (v.name ?? "").trim().split(/\s+/)[0] || "";
  return s.replace(/\{\{\s*([a-zA-Z_.]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g, (_m, key: string, fallback: string | undefined) => {
    const k = key.toLowerCase();
    let val = "";
    if (k === "firstname" || k === "first_name") val = first;
    else if (k === "name") val = v.name ?? "";
    else if (k === "email") val = v.email;
    else if (k.startsWith("field.")) val = v.fields?.[fieldKey(k.slice(6))] ?? "";
    return val || fallback || "";
  });
}

// ---------------- blocks → email ----------------

export type Block =
  | { type: "heading"; text: string }
  | { type: "text"; text: string }
  | { type: "image"; url: string; alt?: string; href?: string }
  | { type: "button"; label: string; url: string }
  | { type: "divider" };

/** Stored form: one flat object per block (Convex validators stay simple). */
export type StoredBlock = { type: "heading" | "text" | "image" | "button" | "divider"; text?: string; url?: string; alt?: string; href?: string; label?: string };

export function toBlock(b: StoredBlock): Block {
  switch (b.type) {
    case "heading":
      return { type: "heading", text: b.text ?? "" };
    case "text":
      return { type: "text", text: b.text ?? "" };
    case "image":
      return { type: "image", url: b.url ?? "", alt: b.alt, href: b.href };
    case "button":
      return { type: "button", label: b.label ?? "", url: b.url ?? "" };
    default:
      return { type: "divider" };
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function safeUrl(u: string | undefined): string | null {
  const s = (u ?? "").trim();
  return /^(https?:|mailto:)/i.test(s) ? s : null;
}

/** **bold**, _italic_ and [links](https://…) in text blocks; everything else is escaped. */
function inline(s: string, link = "#111"): string {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])_(.+?)_(?=[\s).,!?]|$)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
      const u = safeUrl(url.replace(/&amp;/g, "&"));
      return u ? `<a href="${esc(u)}" style="color:${link};text-decoration:underline">${label}</a>` : m;
    });
}

export type RenderOpts = { preheader?: string; unsubscribeUrl: string; postalAddress: string; senderName: string; dark?: boolean };

/** Block layout + one contact → the HTML and plain text of their email. Always ends with unsubscribe + postal address. */
export function renderBroadcast(blocks: Block[], vars: Vars, o: RenderOpts): { html: string; text: string } {
  const P = (s: string) => personalize(s, vars);
  const fg = o.dark ? "#ececee" : "#18181b";
  const soft = o.dark ? "#a0a0a8" : "#6b6b73";
  const bg = o.dark ? "#141416" : "#ffffff";
  const page = o.dark ? "#0b0b0c" : "#f4f4f5";
  const line = o.dark ? "#2a2a2e" : "#e4e4e7";
  const html: string[] = [];
  const text: string[] = [];
  for (const b of blocks) {
    if (b.type === "heading" && b.text.trim()) {
      html.push(`<h1 style="margin:0 0 14px;font-size:24px;line-height:30px;font-weight:600;letter-spacing:-0.02em;color:${fg}">${inline(P(b.text), fg)}</h1>`);
      text.push(P(b.text).toUpperCase());
    } else if (b.type === "text" && b.text.trim()) {
      for (const para of P(b.text).split(/\n{2,}/)) html.push(`<p style="margin:0 0 14px;font-size:15px;line-height:24px;color:${fg}">${inline(para, fg).replace(/\n/g, "<br>")}</p>`);
      text.push(P(b.text).replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)"));
    } else if (b.type === "image") {
      const src = safeUrl(b.url);
      if (!src || !/^https:/i.test(src)) continue;
      const img = `<img src="${esc(src)}" alt="${esc(P(b.alt ?? ""))}" width="520" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:8px;margin:0 0 14px">`;
      const href = safeUrl(b.href);
      html.push(href ? `<a href="${esc(href)}">${img}</a>` : img);
      if (b.alt) text.push(`[${P(b.alt)}]`);
    } else if (b.type === "button") {
      const href = safeUrl(P(b.url));
      if (!href || !b.label.trim()) continue;
      html.push(
        `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:4px 0 18px"><tr><td style="border-radius:8px;background:${fg}"><a href="${esc(href)}" style="display:inline-block;padding:11px 20px;font-size:14px;font-weight:600;color:${bg};text-decoration:none;border-radius:8px">${esc(P(b.label))}</a></td></tr></table>`,
      );
      text.push(`${P(b.label)}: ${href}`);
    } else if (b.type === "divider") {
      html.push(`<hr style="border:0;border-top:1px solid ${line};margin:22px 0">`);
      text.push("---");
    }
  }
  const unsub = esc(o.unsubscribeUrl);
  const footer = `<div style="margin-top:28px;padding-top:16px;border-top:1px solid ${line};font-size:12px;line-height:18px;color:${soft}">You're getting this because you subscribed to ${esc(o.senderName)}. <a href="${unsub}" style="color:${soft};text-decoration:underline">Unsubscribe</a><br>${esc(o.postalAddress).replace(/\n/g, "<br>")}</div>`;
  const pre = o.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(P(o.preheader))}</div>` : "";
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"></head><body style="margin:0;padding:0;background:${page}">${pre}<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${page}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:${bg};border-radius:12px"><tr><td style="padding:32px 36px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;overflow-wrap:anywhere;word-break:break-word">${html.join("")}${footer}</td></tr></table></td></tr></table></body></html>`;
  const plain = `${text.join("\n\n")}\n\n--\nUnsubscribe: ${o.unsubscribeUrl}\n${o.postalAddress}\n`;
  return { html: doc, text: plain };
}

/** What stops a broadcast from going out, or null. */
export function broadcastProblem(b: { subject: string; blocks: Block[]; postalAddress?: string | null }): string | null {
  if (!b.subject.trim()) return "Add a subject.";
  if (!b.blocks.some((x) => (x.type === "text" || x.type === "heading") && x.text.trim())) return "Add some text first.";
  if (!b.postalAddress?.trim()) return "Add your postal address in Settings › Broadcasts. Every broadcast needs one in its footer.";
  for (const x of b.blocks) {
    if (x.type === "button" && x.label.trim() && !safeUrl(x.url.replace(/\{\{[^}]*\}\}/g, "x"))) return `The button “${x.label}” needs a link starting with https://.`;
    if (x.type === "image" && x.url.trim() && !/^https:\/\//i.test(x.url.trim())) return "Images need an https:// link.";
  }
  return null;
}
