import { describe, expect, it } from "vitest";
import {
  buildSearchText,
  extractDataUris,
  formatAddress,
  guessKind,
  htmlToText,
  normalizeSubject,
  parseAddress,
  parseAddressList,
  parseMessageIds,
  participantsKey,
  quoteText,
  replyAllRecipients,
  replySubject,
  snippetOf,
  textToHtml,
} from "./mail";

describe("addresses", () => {
  it("parses names, quotes and bare addresses", () => {
    expect(parseAddress("Maya Chen <Maya@Northwind.studio>")).toEqual({ name: "Maya Chen", address: "maya@northwind.studio" });
    expect(parseAddress('"Okafor, Daniel" <d@x.io>')).toEqual({ name: "Okafor, Daniel", address: "d@x.io" });
    expect(parseAddress("plain@x.io")).toEqual({ address: "plain@x.io" });
    expect(parseAddress("not an address")).toBeNull();
  });
  it("splits lists without breaking quoted commas and drops duplicates", () => {
    const l = parseAddressList(['"Okafor, Daniel" <d@x.io>, maya@y.io; D@X.io', "z@q.co"]);
    expect(l.map((a) => a.address)).toEqual(["d@x.io", "maya@y.io", "z@q.co"]);
  });
  it("formats back, quoting names that need it", () => {
    expect(formatAddress({ name: "Okafor, Daniel", address: "d@x.io" })).toBe('"Okafor, Daniel" <d@x.io>');
    expect(formatAddress({ name: "Maya", address: "m@x.io" })).toBe("Maya <m@x.io>");
  });
});

describe("threading keys", () => {
  it("normalizes subjects across reply and forward prefixes", () => {
    expect(normalizeSubject("Re: RE: Fwd: [team] Q1 plan")).toBe("q1 plan");
    expect(normalizeSubject("AW:  Q1   Plan")).toBe("q1 plan");
    expect(replySubject("Re: hi")).toBe("Re: hi");
    expect(replySubject("hi")).toBe("Re: hi");
  });
  it("makes an order-independent participants key", () => {
    expect(participantsKey([{ address: "b@x" }, { address: "A@x" }, { address: "b@x" }])).toBe("a@x,b@x");
  });
  it("extracts message ids from header values", () => {
    expect(parseMessageIds("<a@x> <b@y>\n <a@x>")).toEqual(["<a@x>", "<b@y>"]);
    expect(parseMessageIds(undefined)).toEqual([]);
  });
});

describe("bodies", () => {
  it("turns HTML into readable text", () => {
    expect(htmlToText("<style>p{}</style><p>Hi&nbsp;Alex,</p><p>Two &amp; three<br>lines</p>")).toBe("Hi Alex,\nTwo & three\nlines");
  });
  it("snips the first lines, skipping quoted replies", () => {
    expect(snippetOf("Sounds good.\n\nOn Mon, Maya wrote:\n> earlier")).toBe("Sounds good.");
    expect(snippetOf("x".repeat(300)).length).toBe(180);
  });
  it("moves data: images out of the HTML", () => {
    const r = extractDataUris('<img src="data:image/png;base64,iVBO Rw0=" alt="a"><div style="background:url(data:image/gif;base64,R0lG)">');
    expect(r.html).toBe('<img src="cid:echo-inline-1" alt="a"><div style="background:url(cid:echo-inline-2)">');
    expect(r.images).toEqual([
      { cid: "echo-inline-1", contentType: "image/png", base64: "iVBORw0=" },
      { cid: "echo-inline-2", contentType: "image/gif", base64: "R0lG" },
    ]);
  });
  it("escapes text when building HTML and keeps quotes as blockquotes", () => {
    const h = textToHtml("Hi <b>\n\n> quoted");
    expect(h).toContain("Hi &lt;b&gt;");
    expect(h).toContain("<blockquote");
  });
  it("quotes the original under a reply", () => {
    expect(quoteText({ fromLabel: "Maya", date: Date.UTC(2026, 10, 30, 10, 42), text: "a\n> b" })).toBe("On Mon, 30 Nov 2026 10:42 UTC, Maya wrote:\n> a\n>> b");
  });
  it("puts names, addresses and files into search text", () => {
    const s = buildSearchText({ subject: "Plan", from: { name: "Maya", address: "m@x.io" }, to: [{ address: "me@h.dev" }], cc: [], text: "body", attachmentNames: ["deck.pdf"] });
    expect(s).toContain("Maya m@x.io");
    expect(s).toContain("deck.pdf");
  });
});

describe("reply all", () => {
  it("replies to everyone except me, sender first, reply-to respected", () => {
    const r = replyAllRecipients({
      from: { address: "maya@x.io" },
      replyTo: [],
      to: [{ address: "me@h.dev" }, { address: "dan@x.io" }],
      cc: [{ address: "pri@x.io" }, { address: "maya@x.io" }],
      mine: ["me@h.dev"],
    });
    expect(r.to.map((a) => a.address)).toEqual(["maya@x.io", "dan@x.io"]);
    expect(r.cc.map((a) => a.address)).toEqual(["pri@x.io"]);
  });
  it("replying to my own sent message goes back to its recipients", () => {
    const r = replyAllRecipients({ from: { address: "me@h.dev" }, replyTo: [], to: [{ address: "dan@x.io" }], cc: [], mine: ["me@h.dev"] });
    expect(r.to.map((a) => a.address)).toEqual(["dan@x.io"]);
  });
});

describe("kind guess", () => {
  it("uses list headers, subjects and sender names", () => {
    expect(guessKind({ from: { address: "news@a.io" }, subject: "Hi", headers: { "list-unsubscribe": "<x>" } })).toBe("newsletter");
    expect(guessKind({ from: { address: "shop@a.io" }, subject: "Receipt for order #1" })).toBe("record");
    expect(guessKind({ from: { address: "noreply@ci.io" }, subject: "Build passed" })).toBe("update");
    expect(guessKind({ from: { name: "DevConf", address: "events@devconf.test" }, subject: "DevConf 2027: early-bird pricing ends Friday" })).toBe("update");
    expect(guessKind({ from: { address: "team@a.io" }, subject: "Product news", headers: { precedence: "bulk" } })).toBe("update");
    expect(guessKind({ from: { address: "bot@a.io" }, subject: "Status", headers: { "auto-submitted": "auto-generated" } })).toBe("update");
    expect(guessKind({ from: { address: "maya@a.io" }, subject: "Coffee?" })).toBe("person");
    expect(guessKind({ from: { address: "evan@a.io" }, subject: "Lunch?" })).toBe("person");
  });
});
