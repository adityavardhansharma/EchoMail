// Resend reports usage on its API responses: how much of the day / month is used, and the per-second rate limit.
// Free accounts get a daily header (100 a day, sent and received both count); paid accounts only the monthly one.

export type UsageReading = {
  dailyUsed?: number;
  monthlyUsed?: number;
  rateLimit?: number;
  rateRemaining?: number;
  /** Seconds until the rate window resets. */
  rateReset?: number;
  /** The reading includes a successful send (POST /emails), where Resend reports the sending quota. */
  fromSend?: boolean;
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

/**
 * The daily header is only sent on Free, but not every response carries it (other endpoints), so a missing daily
 * header alone doesn't mean paid. Free is concluded from any daily header. Paid needs sends without it: at once when
 * nothing said Free, and for an account last seen on Free, on two different UTC days with no daily header in between
 * (an upgrade), so one odd response can't flip it. `hint` is the UTC day of the first such send.
 */
export function nextPlan(
  prev: { plan?: "free" | "paid"; hint?: string },
  seen: UsageReading,
  day: string,
): { plan?: "free" | "paid"; hint?: string } {
  if (seen.dailyUsed !== undefined) return { plan: "free" };
  if (!seen.fromSend || seen.monthlyUsed === undefined) return prev;
  if (prev.plan !== "free") return { plan: "paid" };
  if (prev.hint && prev.hint !== day) return { plan: "paid" };
  return { plan: "free", hint: prev.hint ?? day };
}

/** The stored verdict; rows from before it was stored count as Free if they saw the daily header. */
export function planOf(u: { plan?: "free" | "paid"; dailyUsed?: number }): Plan {
  return u.plan ?? (u.dailyUsed !== undefined ? "free" : "unknown");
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
