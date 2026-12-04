// A thread as a clean, printable document: subject, who and when, each message once.
// No app chrome, no account name, no repeated quoted history; mail HTML goes through the same sanitizer as the reading pane.
import { stripQuoted } from "../../../../convex/lib/agentText";
import { prepareMessageHtml } from "./sanitize";

type Person = { name?: string; address: string };
export type PrintMessage = {
  from: Person;
  to: Person[];
  cc: Person[];
  date: number;
  html: string | null;
  text: string | null;
  attachments: { filename: string; size: number; inline: boolean }[];
};
export type PrintOptions = {
  /** Leave out quoted copies of earlier messages (never in the first message, which may quote a forward). */
  hideQuotes: boolean;
  /** Load remote images through the proxy. Off prints placeholders' absence: images are simply left out. */
  images: boolean;
  proxy: string;
  /** For tests: a DOM window (jsdom). */
  window?: Window;
};

const QUOTE_SELECTORS = [
  "blockquote[type=cite]",
  ".gmail_quote",
  ".gmail_extra",
  ".gmail_attr",
  ".yahoo_quoted",
  ".moz-cite-prefix",
  "#appendonsend",
  "div[id^=divRplyFwdMsg]",
  "div[id^=mail-editor-reference-message-container]",
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const person = (p: Person) => (p.name ? `${esc(p.name)} <span class="addr">&lt;${esc(p.address)}&gt;</span>` : esc(p.address));
const people = (ps: Person[]) => ps.map(person).join(", ");
const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Removes quoted history from a sanitized message body. Outlook's reply header takes everything after it along. */
export function stripQuotedHtml(root: Element): number {
  let removed = 0;
  for (const el of Array.from(root.querySelectorAll("div[id^=divRplyFwdMsg], #appendonsend"))) {
    let next = el.nextElementSibling;
    while (next) {
      const after = next.nextElementSibling;
      next.remove();
      removed++;
      next = after;
    }
  }
  for (const sel of QUOTE_SELECTORS)
    for (const el of Array.from(root.querySelectorAll(sel))) {
      if (!el.isConnected) continue;
      el.remove();
      removed++;
    }
  return removed;
}

function bodyHtml(m: PrintMessage, strip: boolean, opts: PrintOptions): { html: string; quotes: number; images: number } {
  if (m.html) {
    const prepared = prepareMessageHtml(m.html, { allowRemote: opts.images, proxy: opts.proxy, inline: {}, window: opts.window });
    const Parser = ((opts.window ?? window) as Window & typeof globalThis).DOMParser;
    const doc = new Parser().parseFromString(prepared.doc, "text/html");
    const images = doc.body.querySelectorAll("img").length;
    for (const img of Array.from(doc.body.querySelectorAll("img[data-held]"))) img.remove();
    const quotes = strip ? stripQuotedHtml(doc.body) : 0;
    return { html: doc.body.innerHTML, quotes, images };
  }
  const raw = m.text ?? "";
  const text = strip ? stripQuoted(raw) || raw : raw;
  return { html: `<div class="plain">${esc(text)}</div>`, quotes: strip && text !== raw ? 1 : 0, images: 0 };
}

export function buildPrintDoc(subject: string, messages: PrintMessage[], opts: PrintOptions): { html: string; quotesRemoved: number; images: number } {
  let quotesRemoved = 0;
  let images = 0;
  const names = [...new Map(messages.flatMap((m) => [m.from, ...m.to]).map((p) => [p.address, p.name || p.address])).values()];
  const first = messages[0]?.date;
  const last = messages[messages.length - 1]?.date;
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const span = !first ? "" : messages.length === 1 ? when(first) : day(first) === day(last!) ? day(first) : `${day(first)} – ${day(last!)}`;
  const sections = messages.map((m, i) => {
    const body = bodyHtml(m, opts.hideQuotes && i > 0, opts);
    quotesRemoved += body.quotes;
    images += body.images;
    const files = m.attachments.filter((a) => !a.inline);
    return `<section>
<table class="hd"><tr><th>From</th><td>${person(m.from)}</td><td class="when">${esc(when(m.date))}</td></tr>
${m.to.length ? `<tr><th>To</th><td colspan="2">${people(m.to)}</td></tr>` : ""}
${m.cc.length ? `<tr><th>Cc</th><td colspan="2">${people(m.cc)}</td></tr>` : ""}</table>
<div class="body">${body.html}</div>
${files.length ? `<p class="files">Attached: ${files.map((f) => `${esc(f.filename)} (${size(f.size)})`).join(" · ")}</p>` : ""}
</section>`;
  });
  const imgSrc = ["data:", ...(opts.images ? [opts.proxy ? `${opts.proxy.split(":")[0]}:` : "https: http:"] : [])].join(" ");
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:">
<title>${esc(subject)}</title>
<style>
@page { margin: 18mm 16mm; }
html { color-scheme: light; }
body { margin: 0; padding: 24px 28px; font: 10.5pt/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111113; background: #fff; overflow-wrap: anywhere; }
@media print { body { padding: 0; } }
h1 { margin: 0 0 4px; font-size: 17pt; line-height: 1.25; letter-spacing: -0.01em; }
.meta { margin: 0 0 18px; color: #55555c; font-size: 9.5pt; }
section { padding-top: 14px; margin-top: 14px; border-top: 1px solid #d3d3d8; }
section:first-of-type { border-top: 0; margin-top: 0; }
.hd { border-collapse: collapse; margin-bottom: 10px; font-size: 9.5pt; width: 100%; break-inside: avoid; }
.hd th { text-align: left; font-weight: 600; color: #55555c; padding: 1px 10px 1px 0; width: 32px; vertical-align: top; }
.hd td { padding: 1px 0; vertical-align: top; }
.hd .when { text-align: right; color: #55555c; white-space: nowrap; }
.addr { color: #6e6e76; }
.body img { max-width: 100%; height: auto; }
.body table { max-width: 100%; }
.body a { color: #111113; }
.body blockquote { margin: 0 0 0 .8ex; border-left: 2px solid #d3d3d8; padding-left: 1ex; color: #55555c; }
.plain { white-space: pre-wrap; }
.files { margin: 10px 0 0; color: #55555c; font-size: 9.5pt; }
</style></head><body>
<h1>${esc(subject)}</h1>
<p class="meta">${messages.length === 1 ? "1 message" : `${messages.length} messages`} · ${esc(names.slice(0, 4).join(", "))}${names.length > 4 ? ` +${names.length - 4}` : ""}${span ? ` · ${esc(span)}` : ""}</p>
${sections.join("\n")}
</body></html>`;
  return { html, quotesRemoved, images };
}

/** "Q1 launch plan — Dec 3, 2026" */
export function printName(subject: string, date: number): string {
  return `${subject || "Email"} — ${new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}
