import { describe, expect, it } from "vitest";
import { dayKey, nextPlan, planOf, readUsage, untilUtcMidnight, warning } from "./usage";

const h = (o: Record<string, string>) => new Headers(o);

describe("Resend usage headers", () => {
  it("reads quota and rate-limit headers", () => {
    expect(readUsage(h({ "x-resend-daily-quota": "64", "x-resend-monthly-quota": "1284", "ratelimit-limit": "10", "ratelimit-remaining": "9", "ratelimit-reset": "1" }))).toEqual({
      dailyUsed: 64,
      monthlyUsed: 1284,
      rateLimit: 10,
      rateRemaining: 9,
      rateReset: 1,
    });
  });
  it("ignores responses with no usage headers and junk values", () => {
    expect(readUsage(h({ "content-type": "application/json" }))).toBeNull();
    expect(readUsage(h({ "x-resend-monthly-quota": "abc", "ratelimit-limit": "5" }))).toEqual({ rateLimit: 5 });
  });
  it("tells Free from paid by the daily header", () => {
    expect(nextPlan(undefined, { dailyUsed: 3, monthlyUsed: 40 })).toBe("free");
    expect(nextPlan(undefined, { monthlyUsed: 40, fromSend: true })).toBe("paid");
    expect(nextPlan("paid", { dailyUsed: 0 })).toBe("free");
  });
  it("doesn't call Free paid when a response just lacks the daily header", () => {
    expect(nextPlan(undefined, { monthlyUsed: 40 })).toBeUndefined();
    expect(nextPlan("free", { monthlyUsed: 40, rateLimit: 2 })).toBe("free");
    expect(planOf({ plan: "free" })).toBe("free");
    expect(planOf({ dailyUsed: 3 })).toBe("free");
    expect(planOf({})).toBe("unknown");
  });
  it("uses UTC days and finds the next reset", () => {
    expect(dayKey(Date.UTC(2026, 11, 1, 23, 59))).toBe("2026-12-01");
    expect(untilUtcMidnight(Date.UTC(2026, 11, 1, 18, 0))).toBe(6 * 3600_000);
  });
  it("flags usage past the warning line", () => {
    expect(warning(64, 100, 80)).toEqual({ over: false, left: 36, pct: 64 });
    expect(warning(95, 100, 80)).toEqual({ over: true, left: 5, pct: 95 });
    expect(warning(5, 0, 80).over).toBe(false);
  });
});
