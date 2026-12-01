// RFC 5322 / MIME for import (.mbox, .eml) and export. Pure: no Convex or Node imports.
// Raw messages are handled as "binary strings" (one char per byte, latin1) so bytes survive until a
// part's own charset decodes them.
import { formatAddress, parseAddress, parseAddressList, parseMessageIds, type Addr } from "./mail";

// ---------------- encoding helpers ----------------

const utf8 = new TextEncoder();

/** Bytes → binary string. */
export function bytesToBinary(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return s;
}
export function binaryToBytes(bin: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

function decodeCharset(bin: string, charset: string | undefined): string {
  const cs = (charset || "utf-8").toLowerCase().replace(/^"|"$/g, "");
  const bytes = binaryToBytes(bin);
  try {
    return new TextDecoder(cs === "us-ascii" || cs === "ascii" ? "utf-8" : cs, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function decodeQP(s: string, header = false): string {
  let t = header ? s.replace(/_/g, " ") : s.replace(/=\r?\n/g, "");
  t = t.replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  return t;
}

const b64Clean = (s: string) => s.replace(/[^A-Za-z0-9+/=]/g, "");
function decodeB64(s: string): string {
  const clean = b64Clean(s);
  try {
    return atob(clean.length % 4 ? clean.padEnd(clean.length + (4 - (clean.length % 4)), "=") : clean);
  } catch {
    return "";
  }
}

/** =?utf-8?B?…?= and =?iso-8859-1?Q?…?= words in a header value. */
export function decodeWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?[^?]+\?[bBqQ]\?)/g, "$1")
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([bBqQ])\?([^?]*)\?=/g, (_m, cs: string, enc: string, text: string) =>
      decodeCharset(enc.toUpperCase() === "B" ? decodeB64(text) : decodeQP(text, true), cs),
    );
}

/** A header value that may hold raw UTF-8 bytes (common in exports) and encoded words. */
function headerText(bin: string): string {
  // eslint-disable-next-line no-control-regex
  const raw = /[\x80-\xff]/.test(bin) ? decodeCharset(bin, "utf-8") : bin;
  return decodeWords(raw).trim();
}

// ---------------- parsing ----------------

export type RawHeaders = [string, string][];

/** Splits head and body, unfolds continuation lines. */
export function splitMessage(bin: string): { headers: RawHeaders; body: string } {
  const m = bin.match(/\r?\n\r?\n/);
  const head = m ? bin.slice(0, m.index) : bin;
  const body = m ? bin.slice(m.index! + m[0].length) : "";
  const headers: RawHeaders = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1][1] += ` ${line.trim()}`;
    else {
      const i = line.indexOf(":");
      if (i > 0) headers.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
    }
  }
  return { headers, body };
}

const first = (h: RawHeaders, name: string) => h.find(([k]) => k === name)?.[1];
const all = (h: RawHeaders, name: string) => h.filter(([k]) => k === name).map(([, v]) => v);

/** `text/html; charset="utf-8"; name*=UTF-8''r%C3%A9sum%C3%A9.pdf` → value + params (RFC 2231 aware). */
export function parseParams(value: string | undefined): { value: string; params: Record<string, string> } {
  if (!value) return { value: "", params: {} };
  const parts: string[] = [];
  let cur = "";
  let q = false;
  for (const ch of value) {
    if (ch === '"') q = !q;
    if (ch === ";" && !q) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  const continued: Record<string, string[]> = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf("=");
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim().replace(/^"(.*)"$/s, "$1");
    const ext = key.match(/^([^*]+)\*(\d+)?\*?$/);
    if (ext) {
      const base = ext[1];
      if (key.endsWith("*")) {
        const m = val.match(/^([^']*)'[^']*'(.*)$/);
        const cs = m ? m[1] : "utf-8";
        const pct = (m ? m[2] : val).replace(/%([0-9A-Fa-f]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16)));
        val = decodeCharset(pct, cs || "utf-8");
      }
      (continued[base] ??= [])[Number(ext[2] ?? 0)] = val;
    } else params[key] = decodeWords(val);
  }
  for (const [k, v] of Object.entries(continued)) params[k] = v.join("");
  return { value: parts[0].trim().toLowerCase(), params };
}

export type ParsedAttachment = { filename: string; contentType: string; contentId?: string; inline: boolean; base64: string; size: number };

export type ParsedMail = {
  messageId: string | null;
  inReplyTo?: string;
  references: string[];
  from: Addr | null;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  replyTo: Addr[];
  subject: string;
  date: number | null;
  text: string;
  html: string | null;
  attachments: ParsedAttachment[];
  /** Folders and labels the exporting app recorded (X-Gmail-Labels, X-Keywords, X-Folder). */
  labels: string[];
  unread: boolean | null;
  starred: boolean;
  listUnsubscribe?: string;
  listId?: string;
};

function addrList(h: RawHeaders, name: string): Addr[] {
  return parseAddressList(all(h, name).map(headerText));
}

function decodeBody(body: string, enc: string | undefined): string {
  const e = (enc ?? "").toLowerCase().trim();
  if (e === "base64") return decodeB64(body);
  if (e === "quoted-printable") return decodeQP(body);
  return body;
}

function walk(bin: string, out: { text: string | null; html: string | null; attachments: ParsedAttachment[] }, depth = 0) {
  const { headers, body } = splitMessage(bin);
  const ct = parseParams(first(headers, "content-type") ?? "text/plain; charset=us-ascii");
  const cd = parseParams(first(headers, "content-disposition"));
  const enc = first(headers, "content-transfer-encoding");
  if (ct.value.startsWith("multipart/") && ct.params.boundary && depth < 20) {
    const b = `--${ct.params.boundary}`;
    const chunks = body.split(new RegExp(`(?:^|\\r?\\n)${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
    // chunks[0] is the preamble, the last is the epilogue after the closing boundary.
    for (const part of chunks.slice(1)) {
      const p = part.replace(/^\r?\n/, "");
      if (p.trim()) walk(p, out, depth + 1);
    }
    return;
  }
  if (ct.value === "message/rfc822" && cd.value !== "attachment" && depth < 20) {
    // A forwarded message: keep it as an .eml attachment rather than merging its body.
    const raw = decodeBody(body, enc);
    out.attachments.push({ filename: `${headerText(first(splitMessage(raw).headers, "subject") ?? "message").slice(0, 80) || "message"}.eml`, contentType: "message/rfc822", inline: false, base64: btoa(raw), size: raw.length });
    return;
  }
  const filename = cd.params.filename ?? ct.params.name;
  const cid = first(headers, "content-id")?.replace(/^<|>$/g, "").trim();
  const isText = ct.value === "text/plain" || ct.value === "text/html" || ct.value === "";
  const isAttachment = cd.value === "attachment" || !isText || (!!filename && cd.value !== "inline");
  if (!isAttachment && (ct.value === "text/plain" || ct.value === "") && out.text === null) {
    out.text = decodeCharset(decodeBody(body, enc), ct.params.charset);
    return;
  }
  if (!isAttachment && ct.value === "text/html" && out.html === null) {
    out.html = decodeCharset(decodeBody(body, enc), ct.params.charset);
    return;
  }
  if (!isAttachment) {
    // A second text part (e.g. after an attachment): append plain text, drop extra HTML parts.
    if (ct.value !== "text/html") out.text = `${out.text ?? ""}\n\n${decodeCharset(decodeBody(body, enc), ct.params.charset)}`;
    return;
  }
  const isB64 = (enc ?? "").toLowerCase().trim() === "base64";
  const base64 = isB64 ? b64Clean(body) : btoa(decodeBody(body, enc));
  const size = isB64 ? Math.floor((base64.replace(/=+$/, "").length * 3) / 4) : decodeBody(body, enc).length;
  out.attachments.push({
    filename: (filename || (cid ? `${cid}.${ct.value.split("/")[1] ?? "bin"}` : "attachment")).replace(/[\\/\r\n]/g, "_").slice(0, 255),
    contentType: ct.value || "application/octet-stream",
    ...(cid ? { contentId: cid } : {}),
    inline: cd.value === "inline" && !!cid,
    base64,
    size,
  });
}

function parseDateHeader(s: string | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s.replace(/\s+\([^)]*\)\s*$/, ""));
  return Number.isFinite(t) ? t : null;
}

const SYSTEM_LABELS = new Set(["inbox", "sent", "important", "opened", "unread", "starred", "archived", "chat", "drafts", "draft", "spam", "trash", "sent mail", "all mail"]);

/** Gmail and friends: which folder, read state and labels to restore. */
export function parseLabels(h: RawHeaders): { labels: string[]; system: Set<string>; unread: boolean | null; starred: boolean } {
  const raw = [...all(h, "x-gmail-labels"), ...all(h, "x-keywords"), ...all(h, "x-folder")].map(headerText).join(",");
  const items = raw
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((x) => x.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  const system = new Set<string>();
  const labels: string[] = [];
  for (const it of items) {
    const low = it.toLowerCase();
    if (SYSTEM_LABELS.has(low) || low.startsWith("category ")) system.add(low);
    else if (!labels.some((l) => l.toLowerCase() === low)) labels.push(it.slice(0, 40));
  }
  const status = `${first(h, "status") ?? ""}${first(h, "x-status") ?? ""}`;
  let unread: boolean | null = null;
  if (system.has("unread")) unread = true;
  else if (system.has("opened") || /R/.test(status)) unread = false;
  else if (system.size) unread = false;
  const starred = system.has("starred") || /F/.test(first(h, "x-status") ?? "");
  return { labels: labels.slice(0, 20), system, unread, starred };
}

/** One raw message (binary string) → the fields EchoMail stores. */
export function parseEml(bin: string): ParsedMail & { system: string[] } {
  const { headers } = splitMessage(bin);
  const out = { text: null as string | null, html: null as string | null, attachments: [] as ParsedAttachment[] };
  walk(bin, out);
  const fromRaw = first(headers, "from");
  const labels = parseLabels(headers);
  return {
    messageId: parseMessageIds(first(headers, "message-id"))[0] ?? null,
    inReplyTo: parseMessageIds(first(headers, "in-reply-to"))[0],
    references: parseMessageIds(all(headers, "references").join(" ")),
    from: fromRaw ? (parseAddress(headerText(fromRaw)) ?? parseAddressList(headerText(fromRaw))[0] ?? null) : null,
    to: addrList(headers, "to"),
    cc: addrList(headers, "cc"),
    bcc: addrList(headers, "bcc"),
    replyTo: addrList(headers, "reply-to"),
    subject: headerText(first(headers, "subject") ?? "").replace(/\s+/g, " "),
    date: parseDateHeader(first(headers, "date")),
    text: (out.text ?? "").replace(/\r\n/g, "\n"),
    html: out.html,
    attachments: out.attachments,
    labels: labels.labels,
    system: [...labels.system],
    unread: labels.unread,
    starred: labels.starred,
    ...(first(headers, "list-unsubscribe") ? { listUnsubscribe: first(headers, "list-unsubscribe") } : {}),
    ...(first(headers, "list-id") ? { listId: first(headers, "list-id") } : {}),
  };
}

// ---------------- mbox ----------------

/**
 * Finds complete messages in a chunk of an mbox file. A message ends where the next `From ` line starts,
 * or at the end of the file. `consumed` is how many chars (= bytes) the returned messages took, so the
 * caller can resume exactly there. Lines quoted as `>From ` (mboxrd) are unquoted.
 */
export function splitMbox(chunk: string, atEof: boolean): { messages: string[]; consumed: number } {
  const starts: number[] = [];
  const re = /(^|\n)From /g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk))) starts.push(m.index + m[1].length);
  const messages: string[] = [];
  if (!starts.length) return { messages, consumed: atEof ? chunk.length : 0 };
  const ends = atEof ? [...starts.slice(1), chunk.length] : starts.slice(1);
  for (let i = 0; i < ends.length; i++) {
    const s = starts[i];
    const nl = chunk.indexOf("\n", s);
    const body = chunk.slice(nl + 1, ends[i]).replace(/\r?\n$/, "");
    messages.push(body.replace(/^>(>*From )/gm, "$1"));
  }
  return { messages, consumed: atEof ? chunk.length : starts[ends.length] };
}

/** mboxrd quoting for one message, with its `From ` separator line. */
export function mboxEntry(eml: string, sender: string, date: number): string {
  const when = new Date(date).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4");
  const body = eml.replace(/\r\n/g, "\n").replace(/^(>*From )/gm, ">$1");
  return `From ${sender.replace(/\s/g, "") || "MAILER-DAEMON"} ${when}\n${body}${body.endsWith("\n") ? "" : "\n"}\n`;
}

// ---------------- building ----------------

const needsEncoding = (s: string) => /[^\x20-\x7e]/.test(s);
function utf8B64(s: string): string {
  return btoa(bytesToBinary(utf8.encode(s)));
}
/** RFC 2047 encoding for a header value with non-ASCII text. */
export function encodeWord(s: string): string {
  return needsEncoding(s) ? `=?UTF-8?B?${utf8B64(s)}?=` : s;
}
function encodeAddr(a: Addr): string {
  return a.name && needsEncoding(a.name) ? `${encodeWord(a.name)} <${a.address}>` : formatAddress(a);
}
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, "$&\r\n");

export type BuildMail = {
  from: Addr;
  to: Addr[];
  cc: Addr[];
  bcc?: Addr[];
  replyTo?: Addr[];
  subject: string;
  date: number;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  text: string;
  html?: string | null;
  attachments: { filename: string; contentType: string; contentId?: string; inline: boolean; base64: string }[];
  extraHeaders?: Record<string, string>;
};

/** A complete RFC 5322 message (CRLF line ends) for export. */
export function buildEml(m: BuildMail, boundarySeed = "echo"): string {
  const h: string[] = [
    `From: ${encodeAddr(m.from)}`,
    ...(m.to.length ? [`To: ${m.to.map(encodeAddr).join(", ")}`] : []),
    ...(m.cc.length ? [`Cc: ${m.cc.map(encodeAddr).join(", ")}`] : []),
    ...(m.bcc?.length ? [`Bcc: ${m.bcc.map(encodeAddr).join(", ")}`] : []),
    ...(m.replyTo?.length ? [`Reply-To: ${m.replyTo.map(encodeAddr).join(", ")}`] : []),
    `Subject: ${encodeWord(m.subject)}`,
    `Date: ${new Date(m.date).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    ...(m.references?.length ? [`References: ${m.references.join(" ")}`] : []),
    ...Object.entries(m.extraHeaders ?? {}).map(([k, v]) => `${k}: ${encodeWord(v)}`),
    "MIME-Version: 1.0",
  ];
  const textPart = [`Content-Type: text/plain; charset=utf-8`, `Content-Transfer-Encoding: base64`, "", wrap76(utf8B64(m.text))].join("\r\n");
  const htmlPart = m.html ? [`Content-Type: text/html; charset=utf-8`, `Content-Transfer-Encoding: base64`, "", wrap76(utf8B64(m.html))].join("\r\n") : null;
  const alt = `alt-${boundarySeed}`;
  const body = htmlPart ? [`Content-Type: multipart/alternative; boundary="${alt}"`, "", `--${alt}`, textPart, `--${alt}`, htmlPart, `--${alt}--`, ""].join("\r\n") : textPart;
  if (!m.attachments.length) return `${h.join("\r\n")}\r\n${body}`;
  const mix = `mix-${boundarySeed}`;
  const parts = [body];
  for (const a of m.attachments) {
    const name = encodeWord(a.filename).replace(/"/g, "'");
    parts.push(
      [
        `Content-Type: ${a.contentType}; name="${name}"`,
        `Content-Transfer-Encoding: base64`,
        `Content-Disposition: ${a.inline ? "inline" : "attachment"}; filename="${name}"`,
        ...(a.contentId ? [`Content-ID: <${a.contentId}>`] : []),
        "",
        wrap76(a.base64),
      ].join("\r\n"),
    );
  }
  return `${h.join("\r\n")}\r\nContent-Type: multipart/mixed; boundary="${mix}"\r\n\r\n${parts.map((p) => `--${mix}\r\n${p}`).join("\r\n")}\r\n--${mix}--\r\n`;
}

/** A filesystem-safe .eml name for an export zip. */
export function emlName(m: { date: number; subject: string }, n: number): string {
  const day = new Date(m.date).toISOString().slice(0, 10);
  const subj = m.subject.replace(/[^\p{L}\p{N} _.-]+/gu, "").trim().slice(0, 60) || "no subject";
  return `${day} ${subj} ${String(n).padStart(6, "0")}.eml`;
}
