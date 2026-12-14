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
    expect(nextPlan({}, { dailyUsed: 3, monthlyUsed: 40 }, "d1")).toEqual({ plan: "free" });
    expect(nextPlan({}, { monthlyUsed: 40, fromSend: true }, "d1")).toEqual({ plan: "paid" });
    expect(nextPlan({ plan: "paid" }, { dailyUsed: 0 }, "d1")).toEqual({ plan: "free" });
  });
  it("doesn't call Free paid when a response just lacks the daily header", () => {
    expect(nextPlan({}, { monthlyUsed: 40 }, "d1")).toEqual({});
    expect(nextPlan({ plan: "free" }, { monthlyUsed: 40, rateLimit: 2 }, "d1")).toEqual({ plan: "free" });
    expect(planOf({ plan: "free" })).toBe("free");
    expect(planOf({ dailyUsed: 3 })).toBe("free");
    expect(planOf({})).toBe("unknown");
  });
  it("needs sends without the daily header on two days to move Free to paid", () => {
    const send = { monthlyUsed: 40, fromSend: true };
    const d1 = nextPlan({ plan: "free" }, send, "d1");
    expect(d1).toEqual({ plan: "free", hint: "d1" });
    expect(nextPlan(d1, send, "d1")).toEqual({ plan: "free", hint: "d1" });
    const reset = nextPlan(d1, { dailyUsed: 5 }, "d1");
    expect(reset).toEqual({ plan: "free" });
    expect(nextPlan(reset, send, "d2")).toEqual({ plan: "free", hint: "d2" });
    expect(nextPlan(d1, send, "d2")).toEqual({ plan: "paid" });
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
