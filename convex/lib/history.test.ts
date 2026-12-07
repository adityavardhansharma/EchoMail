import { describe, expect, it } from "vitest";
import { Pacer, receivedFor, resendTime, retryDelay, sentFrom, sentToMessage } from "./history";

describe("which Resend mail belongs to an address", () => {
  it("matches received mail by To, Cc or Bcc, ignoring case and display names", () => {
    const e = (o: object) => ({ id: "r1", created_at: "2026-11-01T00:00:00Z", ...o });
    expect(receivedFor(e({ to: ["Hello@Halcyon.dev"] }), "hello@halcyon.dev")).toBe(true);
    expect(receivedFor(e({ to: ["x@y.io"], cc: ["Alex <hello@halcyon.dev>"] }), "hello@halcyon.dev")).toBe(true);
    expect(receivedFor(e({ to: ["x@y.io"], bcc: ["hello@halcyon.dev"] }), "hello@halcyon.dev")).toBe(true);
    expect(receivedFor(e({ to: ["hello2@halcyon.dev"], cc: null }), "hello@halcyon.dev")).toBe(false);
    expect(receivedFor(e({}), "hello@halcyon.dev")).toBe(false);
  });
  it("matches sent mail by its From address only", () => {
    const s = (from: string) => ({ id: "s1", from, created_at: "2026-11-01T00:00:00Z", to: ["hello@halcyon.dev"] });
    expect(sentFrom(s("Alex Morgan <Hello@halcyon.dev>"), "hello@halcyon.dev")).toBe(true);
    expect(sentFrom(s("noreply@halcyon.dev"), "hello@halcyon.dev")).toBe(false);
  });
});

describe("shaping sent mail for storage", () => {
  it("keeps recipients, threading and Resend's timestamp, and arrives read", () => {
    const m = sentToMessage({
      id: "em_9",
      from: "Alex <hello@halcyon.dev>",
      to: ["Maya <maya@northwind.studio>"],
      cc: null,
      created_at: "2026-11-30 10:00:00.123+00",
      subject: " Re: plan ",
      html: "<p>Sounds <b>good</b></p>",
      headers: { "in-reply-to": "<prev@northwind.studio>", references: "<root@x> <prev@northwind.studio>" },
    });
    expect(m.from).toEqual({ name: "Alex", address: "hello@halcyon.dev" });
    expect(m.to).toEqual([{ name: "Maya", address: "maya@northwind.studio" }]);
    expect(m.subject).toBe("Re: plan");
    expect(m.text).toContain("Sounds good");
    expect(m.messageId).toBe("<em_9@resend.outbound>");
    expect(m.inReplyTo).toBe("<prev@northwind.studio>");
    expect(m.references).toEqual(["<root@x>", "<prev@northwind.studio>"]);
    expect(m.date).toBe(Date.UTC(2026, 10, 30, 10, 0, 0, 123));
    expect(m.unread).toBe(false);
  });
  it("uses the Message-ID Resend reports when there is one", () => {
    expect(sentToMessage({ id: "em_1", from: "a@b.io", created_at: "2026-11-30T00:00:00Z", message_id: "<x@b.io>" }).messageId).toBe("<x@b.io>");
  });
  it("reads both of Resend's timestamp styles", () => {
    expect(resendTime("2026-11-30T10:00:00.000Z")).toBe(Date.UTC(2026, 10, 30, 10));
    expect(resendTime("garbage")).toBeNull();
  });
});

describe("pacing Resend calls", () => {
  it("spaces calls out and waits out a 429", async () => {
    let t = 0;
    const waits: number[] = [];
    const p = new Pacer(500, async (ms) => void (waits.push(ms), (t += ms)), () => t);
    await p.turn();
    await p.turn();
    t += 200;
    await p.turn();
    p.backOff(3);
    await p.turn();
    expect(waits).toEqual([500, 300, 3000]);
  });
  it("backs off 2s, 8s, 32s between tries", () => {
    expect([0, 1, 2].map(retryDelay)).toEqual([2000, 8000, 32000]);
  });
});
