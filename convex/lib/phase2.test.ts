import { describe, expect, it } from "vitest";
import { buildReply, parseInvite } from "./ics";
import { isSharedProvider, orgDomain, parseListId, parseUnsubscribe, spamScore, SPAM_THRESHOLD } from "./inboundSignals";
import { describeRule, ruleMatches } from "./rules";
import { fillTemplate, firstNameOf, withSignature, SIGNATURE_MARK } from "./templates";
import { parseWhen, presets } from "./when";
import { matchesOperators, parseSearch } from "./searchQuery";

const INVITE = [
  "BEGIN:VCALENDAR",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  "UID:evt-42@cal.example",
  "DTSTART:20261203T150000Z",
  "DTEND:20261203T160000Z",
  "SUMMARY:Design review\\, round two",
  "LOCATION:Room 4",
  "ORGANIZER;CN=Maya:mailto:Maya@Northwind.studio",
  "SEQUENCE:2",
  "BEGIN:VALARM",
  "SUMMARY:ignored",
  "END:VALARM",
  "DESCRIPTION:a long line that",
  " continues here",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("calendar invites", () => {
  it("reads the event", () => {
    expect(parseInvite(INVITE)).toEqual({
      method: "REQUEST",
      uid: "evt-42@cal.example",
      summary: "Design review, round two",
      start: Date.UTC(2026, 11, 3, 15),
      end: Date.UTC(2026, 11, 3, 16),
      allDay: false,
      location: "Room 4",
      organizer: "maya@northwind.studio",
      sequence: 2,
    });
    expect(parseInvite("BEGIN:VCALENDAR\r\nEND:VCALENDAR")).toBeNull();
  });
  it("builds a METHOD:REPLY for the organizer", () => {
    const r = buildReply({ invite: parseInvite(INVITE)!, attendee: "me@h.dev", name: "Alex", partstat: "ACCEPTED", now: Date.UTC(2026, 10, 30) });
    expect(r).toContain("METHOD:REPLY\r\n");
    expect(r).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN="Alex":mailto:me@h.dev');
    expect(r).toContain("UID:evt-42@cal.example");
    expect(r).toContain("DTSTART:20261203T150000Z");
    expect(r).toContain("SEQUENCE:2");
  });

  it("drops multi-address organizer and escapes CR/LF in UID", () => {
    const inv = parseInvite("BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:abc\r\nORGANIZER:mailto:a@x.com,b@y.com\r\nSUMMARY:Meet\r\nEND:VEVENT\r\nEND:VCALENDAR");
    expect(inv?.organizer).toBeUndefined();
    const reply = buildReply({ invite: { method: "REQUEST", uid: "id1\rATTENDEE:mailto:evil@x.com", summary: "Hi" }, attendee: "me@x.com", partstat: "ACCEPTED", now: 0 });
    expect(reply).toContain("UID:id1 ATTENDEE:mailto:evil@x.com\r\n");
    expect(reply).not.toMatch(/\r\nATTENDEE:mailto:evil@x\.com\r\n/);
  });
});

describe("unsubscribe and lists", () => {
  it("prefers one-click https, keeps bare mailto address without query", () => {
    expect(parseUnsubscribe({ "list-unsubscribe": "<mailto:u@x.io?subject=unsub>, <https://x.io/u/1>", "list-unsubscribe-post": "List-Unsubscribe=One-Click" })).toEqual({
      http: "https://x.io/u/1",
      mailto: "u@x.io",
      oneClick: true,
    });
    expect(parseUnsubscribe({ "list-unsubscribe": "<mailto:a@x.com,b@y.com?subject=hi&body=evil>" })).toBeNull();
    expect(parseUnsubscribe({ "list-unsubscribe": "<https://127.0.0.1/unsub>" })).toBeNull();
    expect(parseUnsubscribe({ "list-unsubscribe": "<https://printer.local/unsub>" })).toBeNull();
    expect(parseUnsubscribe({ "list-unsubscribe": "<http://insecure.io/u>" })).toBeNull();
    expect(parseListId({ "list-id": "Fieldnotes <weekly.fieldnotes.news>" })).toBe("weekly.fieldnotes.news");
  });
});

describe("spam score", () => {
  const from = { name: "Bank", address: "alerts@bank.com" };
  it("stays low for clean mail", () => {
    expect(spamScore({ from, replyTo: [], subject: "Statement", text: "", auth: { spf: "pass", dkim: "pass", dmarc: "pass" } }).score).toBe(0);
  });
  it("adds up failed auth, mismatched reply-to and scam wording, with reasons", () => {
    const v = spamScore({ from, replyTo: [{ address: "x@elsewhere.ru" }], subject: "Your account has been suspended", text: "", auth: { dmarc: "fail" } });
    expect(v.score).toBeGreaterThanOrEqual(SPAM_THRESHOLD);
    expect(v.reasons).toEqual(["DMARC failed", "Replies go to elsewhere.ru", "Common scam wording"]);
  });
  it("treats subdomains as the same organization", () => {
    expect(orgDomain("mail.news.bank.com")).toBe("bank.com");
    expect(orgDomain("shop.example.co.uk")).toBe("example.co.uk");
    expect(spamScore({ from, replyTo: [{ address: "help@support.bank.com" }], subject: "", text: "" }).score).toBe(0);
  });
  it("knows shared providers", () => {
    expect(isSharedProvider("Gmail.com")).toBe(true);
    expect(isSharedProvider("northwind.studio")).toBe(false);
  });
});

describe("rules", () => {
  const m = { from: { name: "Orbit CI", address: "ci@orbit.dev" }, to: [{ address: "me@h.dev" }], cc: [], recipientAddress: "support@h.dev", subject: "Build #12 failed", hasAttachments: false, listId: "builds.orbit.dev" };
  it("needs every condition", () => {
    expect(ruleMatches({ from: "orbit", subject: "failed" }, m)).toBe(true);
    expect(ruleMatches({ from: "orbit", subject: "passed" }, m)).toBe(false);
    expect(ruleMatches({ to: "support@" }, m)).toBe(true);
    expect(ruleMatches({ list: "any" }, m)).toBe(true);
    expect(ruleMatches({ hasAttachment: true }, m)).toBe(false);
    expect(ruleMatches({}, m)).toBe(false);
    expect(describeRule({ from: "orbit", list: "any" })).toBe("from orbit · from a mailing list");
  });
});

describe("templates and signatures", () => {
  it("fills variables and leaves unknown ones", () => {
    expect(fillTemplate("Hi {{firstName}}, {{ date }} {{nope}}", { firstName: "Maya", date: "1 Dec" })).toBe("Hi Maya, 1 Dec {{nope}}");
    expect(fillTemplate("Hi {{firstName}}", {})).toBe("Hi there");
    expect(firstNameOf('"Chen, Maya"', undefined)).toBe("Maya");
    expect(firstNameOf(undefined, "jonas.berg@x.io")).toBe("Jonas");
    expect(firstNameOf(undefined, "info@x.io")).toBeUndefined();
  });
  it("puts the signature above quoted text and swaps it when From changes", () => {
    const body = "Thanks!\n\nOn Mon, Maya wrote:\n> hi";
    const a = withSignature(body, undefined, "Alex");
    expect(a).toBe(`Thanks!${SIGNATURE_MARK}Alex\n\nOn Mon, Maya wrote:\n> hi`);
    expect(withSignature(a, "Alex", "Alex · Support")).toBe(`Thanks!${SIGNATURE_MARK}Alex · Support\n\nOn Mon, Maya wrote:\n> hi`);
    expect(withSignature("Hi", undefined, "S")).toBe(`Hi${SIGNATURE_MARK}S`);
  });
});

describe("snooze and send-later times", () => {
  // Monday 30 Nov 2026, 10:00 in UTC+5:30 (offset -330).
  const tz = -330;
  const now = Date.UTC(2026, 10, 30, 4, 30);
  const local = (d: number, h: number, m = 0) => Date.UTC(2026, 10, d, h, m) + tz * 60_000;
  it("offers presets in local time", () => {
    const p = presets(now, tz);
    expect(p.map((x) => x.label)).toEqual(["Later today", "This evening", "Tomorrow morning", "Next week"]);
    expect(p[1].at).toBe(local(30, 18));
    expect(p[2].at).toBe(local(31, 8)); // Dec 1
    expect(p[3].at).toBe(local(37, 8)); // next Monday, Dec 7
    // After 17:00 "tomorrow morning" comes before "tomorrow evening".
    expect(presets(now + 9 * 3600_000, tz).map((x) => `${x.key} ${x.label}`)).toEqual(["1 Later today", "2 Tomorrow morning", "3 Tomorrow evening", "4 Next week"]);
  });
  it("parses what people type", () => {
    expect(parseWhen("2h", now, tz)).toBe(now + 2 * 3600_000);
    expect(parseWhen("in 3 days", now, tz)).toBe(now + 3 * 86_400_000);
    expect(parseWhen("tomorrow 9am", now, tz)).toBe(local(31, 9));
    expect(parseWhen("fri 14:30", now, tz)).toBe(local(34, 14, 30));
    expect(parseWhen("2026-12-24", now, tz)).toBe(Date.UTC(2026, 11, 24, 8) + tz * 60_000);
    expect(parseWhen("9:00", now, tz)).toBe(local(31, 9)); // already past today
    expect(parseWhen("someday", now, tz)).toBeNull();
  });
});

describe("search additions", () => {
  it("with: matches either side and label: matches labels", () => {
    const m = { from: { address: "me@h.dev" }, to: [{ address: "maya@x.io" }], cc: [], subject: "s", date: 0, hasAttachments: false, folder: "archive", unread: false, starred: false, direction: "out" as const, labels: ["Clients"] };
    expect(matchesOperators(parseSearch("with:maya label:clients"), m)).toBe(true);
    expect(matchesOperators(parseSearch("in:later"), m)).toBe(false);
    expect(matchesOperators(parseSearch(""), { ...m, folder: "spam" })).toBe(false);
  });
});
