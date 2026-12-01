// Parses the search box: free words plus operators.
// from: to: subject: has:attachment in: is:unread is:read is:starred before: after: alias:

export type Folder = "inbox" | "later" | "aside" | "snoozed" | "screener" | "spam" | "archive" | "trash" | "sent" | "starred" | "drafts";

export type ParsedSearch = {
  text: string; // free words, for the full-text index
  from: string[];
  to: string[];
  subject: string[];
  hasAttachment?: boolean;
  in?: Folder | "all";
  unread?: boolean;
  starred?: boolean;
  before?: number; // epoch ms, exclusive
  after?: number; // epoch ms, inclusive
  alias: string[];
  with: string[]; // from or to: a person's whole history
  label: string[];
  errors: string[];
};

const FOLDERS: Record<string, Folder | "all"> = {
  inbox: "inbox", archive: "archive", archived: "archive", done: "archive", trash: "trash", bin: "trash",
  sent: "sent", starred: "starred", drafts: "drafts", all: "all", anywhere: "all",
  later: "later", "reply-later": "later", aside: "aside", "set-aside": "aside", snoozed: "snoozed", screener: "screener", spam: "spam", junk: "spam",
};

/** `2026-11-30`, `2026/11/30`, `30d` (days ago), `2w`, `3m`, `1y`. */
export function parseDate(v: string, now = Date.now()): number | null {
  const rel = v.match(/^(\d+)([dwmy])$/i);
  if (rel) {
    const n = Number(rel[1]);
    const day = 86_400_000;
    const mult = { d: 1, w: 7, m: 30, y: 365 }[rel[2].toLowerCase() as "d" | "w" | "m" | "y"];
    return now - n * mult * day;
  }
  const abs = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (abs) {
    const t = Date.UTC(Number(abs[1]), Number(abs[2]) - 1, Number(abs[3]));
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Splits on spaces but keeps `"quoted phrases"` and `op:"quoted value"` together. */
function tokens(q: string): string[] {
  return q.match(/(?:[^\s"]+:)?"[^"]*"|\S+/g) ?? [];
}

export function parseSearch(q: string, now = Date.now()): ParsedSearch {
  const out: ParsedSearch = { text: "", from: [], to: [], subject: [], alias: [], with: [], label: [], errors: [] };
  const words: string[] = [];
  for (const tok of tokens(q)) {
    const m = tok.match(/^([a-z]+):(.*)$/i);
    const op = m?.[1].toLowerCase();
    const val = m ? m[2].replace(/^"(.*)"$/, "$1").trim() : "";
    if (!m || !val) {
      words.push(tok.replace(/^"(.*)"$/, "$1"));
      continue;
    }
    switch (op) {
      case "from":
        out.from.push(val.toLowerCase());
        break;
      case "to":
      case "cc":
        out.to.push(val.toLowerCase());
        break;
      case "subject":
        out.subject.push(val.toLowerCase());
        break;
      case "alias":
        out.alias.push(val.toLowerCase());
        break;
      case "with":
        out.with.push(val.toLowerCase());
        break;
      case "label":
        out.label.push(val.toLowerCase());
        break;
      case "has":
        if (/^(attachments?|files?)$/i.test(val)) out.hasAttachment = true;
        else out.errors.push(`has:${val} isn't supported. Try has:attachment.`);
        break;
      case "in": {
        const f = FOLDERS[val.toLowerCase()];
        if (f) out.in = f;
        else out.errors.push(`in:${val} isn't a folder. Try in:inbox, in:archive, in:sent or in:trash.`);
        break;
      }
      case "is": {
        const v = val.toLowerCase();
        if (v === "unread") out.unread = true;
        else if (v === "read") out.unread = false;
        else if (v === "starred") out.starred = true;
        else out.errors.push(`is:${val} isn't supported. Try is:unread, is:read or is:starred.`);
        break;
      }
      case "before":
      case "after": {
        const t = parseDate(val, now);
        if (t === null) out.errors.push(`${op}:${val} isn't a date. Use 2026-11-30 or 30d.`);
        else if (op === "before") out.before = t;
        else out.after = t;
        break;
      }
      default:
        words.push(tok);
    }
  }
  out.text = words.join(" ").trim();
  return out;
}

export type SearchableMessage = {
  from: { name?: string; address: string };
  to: { name?: string; address: string }[];
  cc: { name?: string; address: string }[];
  subject: string;
  date: number;
  hasAttachments: boolean;
  folder: string;
  unread: boolean;
  starred: boolean;
  direction: "in" | "out";
  recipientAddress?: string;
  labels?: string[];
};

/** The operator checks that the full-text index can't do. */
export function matchesOperators(p: ParsedSearch, m: SearchableMessage): boolean {
  const who = (a: { name?: string; address: string }) => `${a.name ?? ""} ${a.address}`.toLowerCase();
  if (p.from.length && !p.from.every((f) => who(m.from).includes(f))) return false;
  if (p.to.length) {
    const all = [...m.to, ...m.cc].map(who).join(" ");
    if (!p.to.every((t) => all.includes(t))) return false;
  }
  if (p.subject.length && !p.subject.every((s) => m.subject.toLowerCase().includes(s))) return false;
  if (p.with.length) {
    const everyone = [m.from, ...m.to, ...m.cc].map(who).join(" ");
    if (!p.with.every((w) => everyone.includes(w))) return false;
  }
  if (p.label.length && !p.label.every((l) => (m.labels ?? []).some((x) => x.toLowerCase() === l))) return false;
  if (p.alias.length) {
    const rcpt = (m.recipientAddress ?? "").toLowerCase();
    if (!p.alias.some((a) => rcpt === a || rcpt.startsWith(`${a}@`) || rcpt.includes(a))) return false;
  }
  if (p.hasAttachment && !m.hasAttachments) return false;
  if (p.unread !== undefined && m.unread !== p.unread) return false;
  if (p.starred && !m.starred) return false;
  if (p.before !== undefined && m.date >= p.before) return false;
  if (p.after !== undefined && m.date < p.after) return false;
  if (p.in && p.in !== "all") {
    if (p.in === "sent") return m.direction === "out";
    if (p.in === "starred") return m.starred;
    if (p.in === "drafts") return false;
    if (m.folder !== p.in) return false;
  } else if (!p.in && (m.folder === "trash" || m.folder === "spam")) return false; // trash and spam only when asked for
  return true;
}
