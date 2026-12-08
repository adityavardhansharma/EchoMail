import { describe, expect, it } from "vitest";
import { localMatches } from "./search";
import type { SyncRow } from "../../../../convex/lib/threadRow";

const row = (over: Omit<Partial<SyncRow>, "id"> & { id: string }): SyncRow =>
  ({
    subject: "Hello",
    realSubject: null,
    bounced: false,
    snippet: "body text",
    participants: [{ name: "Maya Chen", address: "maya@northwind.studio" }],
    kind: "person",
    folder: "inbox",
    starred: false,
    unread: false,
    messageCount: 1,
    attachmentCount: 0,
    lastMessageAt: 1_700_000_000_000,
    addressId: null,
    labels: [],
    noReply: false,
    snoozedUntil: null,
    highlight: null,
    hidden: false,
    sentAt: 0,
    ...over,
  }) as unknown as SyncRow;

describe("localMatches instant search", () => {
  const rows = [
    row({ id: "t1", subject: "Q1 Launch Plan", snippet: "Budget attached", unread: true, attachmentCount: 1, labels: ["work"], lastMessageAt: 3000 }),
    row({ id: "t2", subject: "Receipt from Stripe", participants: [{ address: "billing@stripe.com" }], folder: "archive", starred: true, lastMessageAt: 2000 }),
    row({ id: "t3", subject: "Spam offer", folder: "spam", lastMessageAt: 4000 }),
  ];

  it("matches plain words and excludes spam/trash by default", () => {
    expect(localMatches("launch", rows)?.map((r) => r.id)).toEqual(["t1"]);
    expect(localMatches("offer", rows)?.map((r) => r.id)).toEqual([]);
  });

  it("evaluates thread-level operators locally", () => {
    expect(localMatches("from:stripe", rows)?.map((r) => r.id)).toEqual(["t2"]);
    expect(localMatches("has:attachment is:unread", rows)?.map((r) => r.id)).toEqual(["t1"]);
    expect(localMatches("label:work", rows)?.map((r) => r.id)).toEqual(["t1"]);
    expect(localMatches("in:all offer", rows)?.map((r) => r.id)).toEqual(["t3"]);
    expect(localMatches("is:starred", rows)?.map((r) => r.id)).toEqual(["t2"]);
  });

  it("falls back to null for message-only operators like to:", () => {
    expect(localMatches("to:alex@example.com", rows)).toBeNull();
  });
});
