export type Person = { name?: string; address: string };

export const who = (p: Person | undefined | null) => (p ? p.name || p.address.split("@")[0] : "");

export function initials(p: Person | undefined | null): string {
  const n = who(p).replace(/[^\p{L}\p{N} ]/gu, " ").trim();
  const parts = n.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] ?? ""))).toUpperCase() || "··";
}

const DAY = 86_400_000;

// Building an Intl.DateTimeFormat is expensive and every list row formats a time, so each style is built once.
// Same output as toLocale*String(undefined, opts): the options always name the fields, so no defaults are added.
const fmt = (opts: Intl.DateTimeFormatOptions) => {
  let f: Intl.DateTimeFormat | null = null;
  return (d: Date) => (f ??= new Intl.DateTimeFormat(undefined, opts)).format(d);
};
const clock = fmt({ hour: "2-digit", minute: "2-digit", hour12: false });
const weekday = fmt({ weekday: "short" });
const dayMonth = fmt({ day: "numeric", month: "short" });
const dayMonthYear = fmt({ day: "numeric", month: "short", year: "numeric" });
const long = fmt({ weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** 10:42 today, "Yesterday", weekday this week, "14 Nov" this year, "14 Nov 2025" before. */
export function shortTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (ts >= today.getTime()) return clock(d);
  if (ts >= today.getTime() - DAY) return "Yesterday";
  if (ts >= today.getTime() - 6 * DAY) return weekday(d);
  if (d.getFullYear() === today.getFullYear()) return dayMonth(d);
  return dayMonthYear(d);
}

export function longTime(ts: number): string {
  return long(new Date(ts));
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function fileTag(name: string, type: string): string {
  const ext = name.includes(".") ? name.split(".").pop()! : type.split("/")[1] ?? "file";
  return ext.slice(0, 4).toUpperCase();
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
