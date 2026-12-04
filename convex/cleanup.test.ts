import { describe, expect, it } from "vitest";
import type { Id } from "./_generated/dataModel";
import { aggregate, UNSUB_GRACE_MS, unsubscribeHow } from "./cleanup";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 3, 12);
let n = 0;
const msg = (from: string, daysAgo: number, extra: Record<string, unknown> = {}) => ({
  _id: `m${++n}` as Id<"messages">,
  threadId: `t${extra.thread ?? n}` as Id<"threads">,
  from: { address: from, name: from.split("@")[0] },
  fromAddress: from,
  date: now - daysAgo * DAY,
  unread: true,
  folder: "inbox" as const,
  ...extra,
});

describe("cleanup aggregation", () => {
  it("counts mail, reads and inbox threads per sender, newest name wins", () => {
    const out = aggregate(
      [
        msg("news@margin.news", 1, { from: { address: "news@margin.news", name: "The Margin" } }),
        msg("news@margin.news", 8, { unread: false, folder: "archive" }),
        msg("news@margin.news", 15, { unread: false, folder: "archive" }),
        msg("dana@ruiz.com", 2),
      ],
      now,
      13,
    );
    const margin = out.find((s) => s.address === "news@margin.news")!;
    expect(margin).toMatchObject({ count: 3, read: 2, inInbox: 1, name: "The Margin" });
    expect(margin.weeks.reduce((a, b) => a + b, 0)).toBe(3);
    expect(margin.weeks.at(-1)).toBe(1);
  });

  it("picks the best unsubscribe method and calls out senders that ignore one", () => {
    expect(unsubscribeHow({ oneClick: true, http: "https://x/u" })).toBe("one-click");
    expect(unsubscribeHow({ oneClick: false, http: "https://x/u", mailto: "mailto:u@x" })).toBe("email");
    expect(unsubscribeHow({ oneClick: false, http: "https://x/u" })).toBe("page");
    expect(unsubscribeHow(undefined)).toBeNull();

    const unsubAt = now - 10 * DAY;
    const stopped = aggregate([msg("a@x.com", 12, { unsubscribe: { oneClick: true, http: "https://x" }, unsubscribedAt: unsubAt })], now, 13)[0];
    expect(stopped).toMatchObject({ unsubscribedAt: unsubAt, ignoredUnsubscribe: 0, unsubscribe: null });

    const ignored = aggregate(
      [
        msg("b@y.com", 12, { unsubscribe: { oneClick: true, http: "https://y" }, unsubscribedAt: unsubAt }),
        msg("b@y.com", 9, { unsubscribe: { oneClick: true, http: "https://y" } }), // inside the grace period
        msg("b@y.com", 2, { unsubscribe: { oneClick: true, http: "https://y" } }),
      ],
      now,
      13,
    )[0];
    expect(UNSUB_GRACE_MS).toBe(3 * DAY);
    expect(ignored.ignoredUnsubscribe).toBe(1);
    expect(ignored.unsubscribe?.how).toBe("one-click");
  });
});
