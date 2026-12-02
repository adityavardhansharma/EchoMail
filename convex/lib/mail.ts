// Pure mail helpers shared by ingest, send, search and the app. No Convex or Node imports.

export type Addr = { name?: string; address: string };

/** Parses `Name <a@b.c>`, `"Last, First" <a@b.c>` or a bare `a@b.c`. Lowercases the address. */
export function parseAddress(input: string): Addr | null {
  const s = input.trim();
  if (!s) return null;
  const angle = s.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  if (angle) {
    const name = angle[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"').trim();
    return { ...(name ? { name } : {}), address: angle[2].toLowerCase() };
  }
  const bare = s.replace(/^mailto:/i, "");
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(bare) ? { address: bare.toLowerCase() } : null;
}

/** Splits an address list on commas that are not inside quotes or angle brackets. */
export function parseAddressList(input: string | string[] | null | undefined): Addr[] {
  if (!input) return [];
  const parts: string[] = [];
  for (const chunk of Array.isArray(input) ? input : [input]) {
    let cur = "";
    let quoted = false;
    let angle = 0;
    for (const ch of chunk) {
      if (ch === '"') quoted = !quoted;
      else if (ch === "<") angle++;
      else if (ch === ">") angle = Math.max(0, angle - 1);
      if ((ch === "," || ch === ";") && !quoted && angle === 0) {
        parts.push(cur);
        cur = "";
      } else cur += ch;
    }
    parts.push(cur);
  }
  const seen = new Set<string>();
  const out: Addr[] = [];
  for (const p of parts) {
    const a = parseAddress(p);
    if (a && !seen.has(a.address)) {
      seen.add(a.address);
      out.push(a);
    }
  }
  return out;
}

export function formatAddress(a: Addr): string {
  if (!a.name) return a.address;
  const needsQuotes = /[",;:<>@()[\]\\]/.test(a.name);
  return `${needsQuotes ? `"${a.name.replace(/(["\\])/g, "\\$1")}"` : a.name} <${a.address}>`;
}

export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** Strips any number of Re:/Fwd:/Fw:/AW:/SV: prefixes and list tags, for threading. */
export function normalizeSubject(subject: string): string {
  let s = subject.trim();
  for (;;) {
    const next = s.replace(/^(\s*(re|fwd?|aw|sv|wg|antw)\s*(\[\d+\])?\s*:\s*)/i, "").replace(/^\[[^\]]{1,40}\]\s*/, "");
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, " ").toLowerCase();
}

export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
}
export function forwardSubject(subject: string): string {
  return /^\s*fwd?\s*:/i.test(subject) ? subject : `Fwd: ${subject}`;
}

/** Everyone on a message, as one stable key. Used for the subject fallback in threading. */
export function participantsKey(addrs: Addr[]): string {
  return [...new Set(addrs.map((a) => a.address.toLowerCase()))].sort().join(",");
}

/** Message-IDs from a References / In-Reply-To header value. */
export function parseMessageIds(value: string | string[] | null | undefined): string[] {
  if (!value) return [];
  const text = Array.isArray(value) ? value.join(" ") : value;
  const ids = text.match(/<[^<>\s]+>/g);
  return ids ? [...new Set(ids)] : [];
}

/** Case-insensitive header lookup over Resend's lowercase-keyed header object. */
export function header(headers: Record<string, unknown> | null | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === want) return Array.isArray(v) ? v.map(String).join(" ") : v == null ? undefined : String(v);
  }
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** Good-enough HTML → text for snippets and search. Rendering uses the real HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** One line for the list: drops quoted replies and signatures-ish noise. */
export function snippetOf(text: string, max = 180): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    const l = line.trim();
    if (/^on .{4,120}wrote:$/i.test(l) || /^-{2,}\s*(original|forwarded) message/i.test(l)) break;
    if (l.startsWith(">")) continue;
    if (l) kept.push(l);
    if (kept.join(" ").length > max) break;
  }
  const s = kept.join(" ").replace(/\s+/g, " ");
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export const SEARCH_TEXT_MAX = 16_000;

export function buildSearchText(m: { subject: string; from: Addr; to: Addr[]; cc: Addr[]; text: string; attachmentNames?: string[] }): string {
  const who = (a: Addr) => `${a.name ?? ""} ${a.address}`;
  return [m.subject, who(m.from), ...m.to.map(who), ...m.cc.map(who), ...(m.attachmentNames ?? []), m.text]
    .join(" \n")
    .replace(/\s+/g, " ")
    .slice(0, SEARCH_TEXT_MAX);
}

export type InlineData = { cid: string; contentType: string; base64: string };

/**
 * Moves inline `data:` images out of the HTML (they bloat documents past Convex's limits).
 * Each becomes `cid:<generated>` and is returned for upload to storage.
 */
export function extractDataUris(html: string, prefix = "echo-inline"): { html: string; images: InlineData[] } {
  const images: InlineData[] = [];
  const out = html.replace(/(["'(])data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)(["')])/gi, (_m, open: string, type: string, data: string, close: string) => {
    const cid = `${prefix}-${images.length + 1}`;
    images.push({ cid, contentType: type.toLowerCase(), base64: data.replace(/\s+/g, "") });
    return `${open}cid:${cid}${close}`;
  });
  return { html: out, images };
}

export type MailKind = "person" | "newsletter" | "record" | "update";

/** Shape is category: a first guess at ingest (People, Newsletters, Records, Updates). */
export function guessKind(o: { from: Addr; subject: string; headers?: Record<string, unknown> | null }): MailKind {
  const h = o.headers ?? {};
  const local = o.from.address.split("@")[0];
  if (header(h, "list-unsubscribe") || header(h, "list-id")) return "newsletter";
  if (/receipt|invoice|order|booking|confirmation|statement|payment|ticket/i.test(o.subject)) return "record";
  if (
    /^(no-?reply|do-?not-?reply|notifications?|alerts?|updates?|mailer-daemon|bounce|info|news)/i.test(local) ||
    /^(events?|announcements?|digest|marketing|promotions?|promo|community|automated|billing|security|system|postmaster)(?:[._+-]|$)/i.test(local) ||
    /^(bulk|list|junk)$/i.test((header(h, "precedence") ?? "").trim()) ||
    /^auto-/i.test((header(h, "auto-submitted") ?? "").trim())
  ) {
    return "update";
  }
  return "person";
}

/** The quoted block under a reply. */
export function quoteText(o: { fromLabel: string; date: number; text: string }): string {
  const when = new Date(o.date).toUTCString().replace(/:\d\d GMT$/, " UTC");
  const quoted = o.text
    .split("\n")
    .map((l) => (l.startsWith(">") ? `>${l}` : `> ${l}`))
    .join("\n");
  return `On ${when}, ${o.fromLabel} wrote:\n${quoted}`;
}

export function forwardBlock(o: { from: Addr; to: Addr[]; date: number; subject: string; text: string }): string {
  return [
    "---------- Forwarded message ---------",
    `From: ${formatAddress(o.from)}`,
    `Date: ${new Date(o.date).toUTCString()}`,
    `Subject: ${o.subject}`,
    `To: ${o.to.map(formatAddress).join(", ")}`,
    "",
    o.text,
  ].join("\n");
}

/** Recipients for reply-all: everyone except my own addresses, original sender first. */
export function replyAllRecipients(o: { from: Addr; replyTo: Addr[]; to: Addr[]; cc: Addr[]; mine: string[] }): { to: Addr[]; cc: Addr[] } {
  const mine = new Set(o.mine.map((a) => a.toLowerCase()));
  const seen = new Set<string>();
  const keep = (list: Addr[]) =>
    list.filter((a) => {
      const k = a.address.toLowerCase();
      if (mine.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const primary = o.replyTo.length ? o.replyTo : [o.from];
  const to = keep([...primary, ...o.to]);
  const cc = keep(o.cc);
  // Replying to my own sent message: go back to its original recipients.
  if (to.length === 0 && !mine.has(o.from.address)) return { to: [o.from], cc };
  return { to: to.length ? to : keep(o.to), cc };
}

/** Plain text → simple, safe HTML for the outgoing message. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  const body = blocks
    .map((b) => {
      const lines = b.split("\n");
      if (lines.every((l) => l.startsWith(">"))) {
        const inner = lines.map((l) => l.replace(/^> ?/, "")).join("\n");
        return `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${textToHtml(inner)}</blockquote>`;
      }
      return `<p style="margin:0 0 1em">${lines.map(esc).join("<br>")}</p>`;
    })
    .join("\n");
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5">${body}</div>`;
}

export const MAX_RECIPIENTS = 50;

/** The sentence to show when a draft's recipients can't be sent to, or null. */
export function recipientsProblem(to: string, cc: string, bcc: string): string | null {
  const bad = [to, cc, bcc].join(",").split(/[,;]/).map((x) => x.trim()).filter((x) => x && !parseAddressList(x).length);
  if (bad.length) return `“${bad[0]}” isn't an email address.`;
  const n = parseAddressList(to).length + parseAddressList(cc).length + parseAddressList(bcc).length;
  if (!n) return "Add at least one recipient.";
  if (n > MAX_RECIPIENTS) return `Send to at most ${MAX_RECIPIENTS} people at once.`;
  return null;
}
