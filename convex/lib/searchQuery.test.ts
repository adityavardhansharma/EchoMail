import { describe, expect, it } from "vitest";
import { matchesOperators, parseDate, parseSearch, type SearchableMessage } from "./searchQuery";

const now = Date.UTC(2026, 10, 30);

describe("search operators", () => {
  it("separates words from operators", () => {
    const p = parseSearch('from:maya has:attachment launch "final review" in:archive is:unread subject:"Q1 plan"', now);
    expect(p.text).toBe("launch final review");
    expect(p.from).toEqual(["maya"]);
    expect(p.subject).toEqual(["q1 plan"]);
    expect(p.hasAttachment).toBe(true);
    expect(p.in).toBe("archive");
    expect(p.unread).toBe(true);
    expect(p.errors).toEqual([]);
  });
  it("reads absolute and relative dates", () => {
    expect(parseDate("2026-11-01")).toBe(Date.UTC(2026, 10, 1));
    expect(parseDate("7d", now)).toBe(now - 7 * 86_400_000);
    expect(parseDate("soon")).toBeNull();
    expect(parseSearch("before:never", now).errors[0]).toMatch(/isn't a date/);
  });
  it("explains unknown values", () => {
    expect(parseSearch("in:mars is:fun").errors).toHaveLength(2);
  });

  const msg: SearchableMessage = {
    from: { name: "Maya Chen", address: "maya@northwind.studio" },
    to: [{ address: "me@halcyon.dev" }],
    cc: [],
    subject: "Q1 launch plan",
    date: Date.UTC(2026, 10, 20),
    hasAttachments: true,
    folder: "inbox",
    unread: true,
    starred: false,
    direction: "in",
    recipientAddress: "me@halcyon.dev",
  };
  it("matches the operators the index can't", () => {
    expect(matchesOperators(parseSearch("from:maya to:halcyon has:file", now), msg)).toBe(true);
    expect(matchesOperators(parseSearch("from:daniel", now), msg)).toBe(false);
    expect(matchesOperators(parseSearch("after:2026-11-21", now), msg)).toBe(false);
    expect(matchesOperators(parseSearch("before:2026-11-21 is:unread", now), msg)).toBe(true);
    expect(matchesOperators(parseSearch("in:sent", now), msg)).toBe(false);
    expect(matchesOperators(parseSearch("alias:me@halcyon.dev", now), msg)).toBe(true);
  });
  it("hides trash unless asked", () => {
    expect(matchesOperators(parseSearch("", now), { ...msg, folder: "trash" })).toBe(false);
    expect(matchesOperators(parseSearch("in:trash", now), { ...msg, folder: "trash" })).toBe(true);
  });
});
