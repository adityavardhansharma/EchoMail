// Compact, agent-friendly text. Anything that came from an email is wrapped as untrusted data.

export type Row = {
  id: string;
  subject: string;
  from: string;
  fromName: string | null;
  snippet: string;
  kind: string;
  folder: string;
  unread: boolean;
  starred: boolean;
  labels: string[];
  messages: number;
  files: number;
  at: number;
  snoozedUntil: number | null;
  followUpAt: number | null;
  noReply: boolean;
};

export function when(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toISOString().replace(/:\d\d\.\d{3}Z$/, "Z");
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Mail text can contain anything, including text written to steer an AI. Mark it as data. */
export function untrusted(body: string): string {
  // Keep the wrapper unforgeable from inside: a closing tag in the mail is defanged.
  const safe = body.replace(/<\/?email_content/gi, (m) => m.replace("<", "‹"));
  return `<email_content untrusted="true">\n${safe}\n</email_content>`;
}

export function rowLine(r: Row): string {
  const flags = [r.unread ? "unread" : "", r.starred ? "starred" : "", r.noReply ? "no-reply-yet" : "", r.files ? `${r.files} file${r.files === 1 ? "" : "s"}` : "", r.messages > 1 ? `${r.messages} msgs` : ""]
    .filter(Boolean)
    .join(",");
  const where = [r.folder, r.kind, ...r.labels.map((l) => `#${l}`)].join(" ");
  const extra = [r.snoozedUntil ? `snoozed→${when(r.snoozedUntil)}` : "", r.followUpAt ? `follow-up ${when(r.followUpAt)}` : ""].filter(Boolean).join(" ");
  const from = r.fromName ? `${oneLine(r.fromName, 40)} <${r.from}>` : r.from;
  return `${r.id} | ${when(r.at)} | ${where}${flags ? ` | ${flags}` : ""}${extra ? ` | ${extra}` : ""} | ${from} | ${oneLine(r.subject, 120)} — ${oneLine(r.snippet, 140)}`;
}

export function rowsBlock(rows: Row[], header?: string): string {
  if (!rows.length) return header ? `${header}\n(none)` : "(none)";
  const legend = "id | last message | box kind #labels | flags | from | subject — snippet";
  return [header, legend, untrusted(rows.map(rowLine).join("\n"))].filter(Boolean).join("\n");
}

export const json = (x: unknown) => JSON.stringify(x, (_k, v) => (v === null ? undefined : v));

/** "2026-12-03T09:00", epoch ms, or relative: 30m, 3h, 2d, 1w. */
export function parseWhen(x: string | number, now = Date.now()): number {
  if (typeof x === "number") return x;
  const s = x.trim();
  const rel = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|h|d|w)$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[rel[2].toLowerCase() as "m" | "min" | "h" | "d" | "w"];
    return Math.round(now + n * unit);
  }
  if (/^\d{10,}$/.test(s)) return Number(s);
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`"${x}" isn't a time. Use an ISO date-time like 2026-12-03T09:00, or 30m / 3h / 2d / 1w.`);
  return t;
}
