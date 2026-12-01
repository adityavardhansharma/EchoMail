// Resend reports usage on its API responses: how much of the day / month is used, and the per-second rate limit.
// Free accounts get a daily header (100 a day, sent and received both count); paid accounts only the monthly one.

export type UsageReading = {
  dailyUsed?: number;
  monthlyUsed?: number;
  rateLimit?: number;
  rateRemaining?: number;
  /** Seconds until the rate window resets. */
  rateReset?: number;
};

/** Free-plan limits, used when the daily header shows the account is on Free. */
export const FREE = { daily: 100, monthly: 3000 } as const;

type HeaderBag = { get(name: string): string | null };

const num = (h: HeaderBag, name: string): number | undefined => {
  const raw = h.get(name);
  if (raw == null || raw.trim() === "") return undefined;
  const n = Number(raw.split(/[;,]/)[0].trim());
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

export function readUsage(h: HeaderBag): UsageReading | null {
  const r: UsageReading = {
    dailyUsed: num(h, "x-resend-daily-quota"),
    monthlyUsed: num(h, "x-resend-monthly-quota"),
    rateLimit: num(h, "ratelimit-limit"),
    rateRemaining: num(h, "ratelimit-remaining"),
    rateReset: num(h, "ratelimit-reset"),
  };
  return Object.values(r).some((v) => v !== undefined) ? r : null;
}

export type Plan = "free" | "paid" | "unknown";

/** The daily header only exists on Free. Without any quota header yet, we can't tell. */
export function planOf(seen: { dailyUsed?: number; monthlyUsed?: number }): Plan {
  if (seen.dailyUsed !== undefined) return "free";
  if (seen.monthlyUsed !== undefined) return "paid";
  return "unknown";
}

/** UTC day and month keys: Resend's daily quota resets at midnight UTC. */
export const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
export const monthKey = (t: number) => new Date(t).toISOString().slice(0, 7);

/** Milliseconds until the next UTC midnight. */
export function untilUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

/** Whether usage has crossed the warning line (a percentage), and how many emails are left today. */
export function warning(used: number, limit: number, linePct: number): { over: boolean; left: number; pct: number } {
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;
  return { over: limit > 0 && pct >= linePct, left: Math.max(0, limit - used), pct };
}
