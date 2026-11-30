import { describe, expect, it } from "vitest";
import { normalizeReceived } from "./ingest";

describe("normalizing received mail", () => {
  it("prefers full headers for names, threading and the sent date", () => {
    const n = normalizeReceived({
      id: "em_1",
      from: "maya@northwind.studio",
      to: ["me@halcyon.dev"],
      created_at: "2026-11-30T10:42:00.000Z",
      subject: "Re: Q1 plan",
      message_id: "<abc@northwind.studio>",
      received_for: ["Me@halcyon.dev"],
      headers: {
        from: "Maya Chen <maya@northwind.studio>",
        to: "Alex <me@halcyon.dev>, dan@x.io",
        "in-reply-to": "<prev@halcyon.dev>",
        references: "<root@halcyon.dev> <prev@halcyon.dev>",
        date: "Mon, 30 Nov 2026 10:41:00 +0000",
      },
    });
    expect(n.from).toEqual({ name: "Maya Chen", address: "maya@northwind.studio" });
    expect(n.to.map((a) => a.address)).toEqual(["me@halcyon.dev", "dan@x.io"]);
    expect(n.inReplyTo).toBe("<prev@halcyon.dev>");
    expect(n.references).toEqual(["<root@halcyon.dev>", "<prev@halcyon.dev>"]);
    expect(n.date).toBe(Date.UTC(2026, 10, 30, 10, 41));
    expect(n.receivedFor).toEqual(["me@halcyon.dev"]);
  });
  it("falls back when headers are missing", () => {
    const n = normalizeReceived({ id: "em_2", from: "x@y.io", created_at: "2026-11-30 10:00:00.123+00" });
    expect(n.messageId).toBe("<em_2@resend.inbound>");
    expect(n.date).toBe(Date.UTC(2026, 10, 30, 10, 0, 0, 123));
  });
});
