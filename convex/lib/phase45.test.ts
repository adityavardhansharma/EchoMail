import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hotp, otpauthUri, stepAt, verifyTotp } from "./totp";
import { buildEml, decodeWords, mboxEntry, parseEml, parseParams, splitMbox, bytesToBinary } from "./mime";
import { broadcastProblem, contactsFromCsv, matchesSegment, parseCsv, personalize, renderBroadcast, segmentLabel } from "./lists";

const enc = new TextEncoder();
const bin = (s: string) => bytesToBinary(enc.encode(s));

describe("TOTP", () => {
  it("round-trips base32", () => {
    const b = new Uint8Array([1, 2, 3, 250, 99, 0, 7]);
    expect([...base32Decode(base32Encode(b))]).toEqual([...b]);
    expect(base32Encode(enc.encode("12345678901234567890"))).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("matches the RFC 6238 SHA-1 vectors (last 6 digits)", async () => {
    const secret = base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(await hotp(secret, stepAt(59_000))).toBe("287082");
    expect(await hotp(secret, stepAt(1111111109_000))).toBe("081804");
    expect(await hotp(secret, stepAt(2000000000_000))).toBe("279037");
  });

  it("accepts one step of drift and refuses reuse", async () => {
    const s = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const now = 1111111109_000;
    const prev = await hotp(base32Decode(s), stepAt(now) - 1);
    expect(await verifyTotp(s, prev, now)).toBe(stepAt(now) - 1);
    expect(await verifyTotp(s, prev, now, stepAt(now) - 1)).toBeNull();
    expect(await verifyTotp(s, "000000", now)).toBeNull();
    expect(await verifyTotp(s, "12ab56", now)).toBeNull();
    expect(otpauthUri({ secret: s, account: "mia" })).toContain("otpauth://totp/EchoMail%3Amia?secret=");
  });
});

describe("MIME", () => {
  it("decodes encoded words and RFC 2231 params", () => {
    expect(decodeWords("=?UTF-8?B?SGVsbG8gd8O2cmxk?= =?utf-8?Q?_again?=")).toBe("Hello wörld again");
    expect(decodeWords("=?iso-8859-1?Q?caf=E9?=")).toBe("café");
    expect(parseParams(`attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`).params.filename).toBe("résumé.pdf");
    expect(parseParams(`attachment; filename*0="long"; filename*1="name.txt"`).params.filename).toBe("longname.txt");
  });

  it("parses a multipart message with Gmail labels", () => {
    const raw = [
      "X-Gmail-Labels: Inbox,Unread,Clients,\"Q4, plans\"",
      "From: =?UTF-8?Q?Mar=C3=ADa?= <maria@northwind.test>",
      "To: me@example.test, \"Ops\" <ops@example.test>",
      "Subject: Launch",
      "Date: Tue, 03 Nov 2026 10:00:00 +0000",
      "Message-ID: <abc@northwind.test>",
      "In-Reply-To: <root@example.test>",
      "References: <root@example.test>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="X"',
      "",
      "--X",
      'Content-Type: multipart/alternative; boundary="Y"',
      "",
      "--Y",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Caf=C3=A9 at 10 =",
      "sharp.",
      "--Y",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>Café at 10</p>",
      "--Y--",
      "--X",
      'Content-Type: application/pdf; name="plan.pdf"',
      "Content-Disposition: attachment; filename=\"plan.pdf\"",
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0x",
      "--X--",
      "",
    ].join("\r\n");
    const m = parseEml(bin(raw));
    expect(m.from).toEqual({ name: "María", address: "maria@northwind.test" });
    expect(m.to.map((a) => a.address)).toEqual(["me@example.test", "ops@example.test"]);
    expect(m.subject).toBe("Launch");
    expect(m.messageId).toBe("<abc@northwind.test>");
    expect(m.inReplyTo).toBe("<root@example.test>");
    expect(m.text).toBe("Café at 10 sharp.");
    expect(m.html).toBe("<p>Café at 10</p>");
    expect(m.attachments).toEqual([{ filename: "plan.pdf", contentType: "application/pdf", inline: false, base64: "JVBERi0x", size: 6 }]);
    expect(m.labels).toEqual(["Clients", "Q4, plans"]);
    expect(m.system).toEqual(expect.arrayContaining(["inbox", "unread"]));
    expect(m.unread).toBe(true);
    expect(m.date).toBe(Date.UTC(2026, 10, 3, 10));
  });

  it("builds a message that parses back the same", () => {
    const eml = buildEml({
      from: { name: "Zoë", address: "zoe@x.test" },
      to: [{ address: "a@y.test" }],
      cc: [],
      subject: "Grüße",
      date: Date.UTC(2026, 0, 2, 3, 4, 5),
      messageId: "<m1@x.test>",
      references: ["<r@x.test>"],
      text: "Hallo ✓",
      html: "<b>Hallo ✓</b>",
      attachments: [{ filename: "a.txt", contentType: "text/plain", inline: false, base64: btoa("hi there") }],
    });
    const m = parseEml(bin(eml));
    expect(m.from).toEqual({ name: "Zoë", address: "zoe@x.test" });
    expect(m.subject).toBe("Grüße");
    expect(m.text.trim()).toBe("Hallo ✓");
    expect(m.html?.trim()).toBe("<b>Hallo ✓</b>");
    expect(m.references).toEqual(["<r@x.test>"]);
    expect(atob(m.attachments[0].base64)).toBe("hi there");
    expect(m.date).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  });

  it("splits mbox chunks, keeps the incomplete tail, and unquotes From lines", () => {
    const a = mboxEntry("Subject: one\r\n\r\nFrom here on\r\nbody", "a@x.test", Date.UTC(2026, 0, 1));
    const b = mboxEntry("Subject: two\n\nhi", "b@x.test", Date.UTC(2026, 0, 2));
    expect(a).toContain("\n>From here on\n");
    const all = a + b;
    const partial = splitMbox(all.slice(0, a.length + 10), false);
    expect(partial.messages).toHaveLength(1);
    expect(partial.consumed).toBe(a.length);
    expect(partial.messages[0]).toBe("Subject: one\n\nFrom here on\nbody\n");
    const rest = splitMbox(all.slice(partial.consumed), true);
    expect(rest.messages).toEqual(["Subject: two\n\nhi\n"]);
    expect(rest.consumed).toBe(b.length);
  });
});

describe("lists", () => {
  it("parses CSV with quotes and picks columns", () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    const r = contactsFromCsv("Email;First name;Last name;Company;Tags\nana@x.test;Ana;Lee;Northwind;vip, beta\nnot-an-email;B;C;D;\nana@x.test;dup;;;\n");
    expect(r.skipped).toBe(2);
    expect(r.contacts).toEqual([{ email: "ana@x.test", name: "Ana Lee", fields: { company: "Northwind", first_name: "Ana" }, tags: ["vip", "beta"] }]);
  });

  it("matches segments", () => {
    const c = { status: "subscribed", tags: ["vip"], fields: { plan: "Pro" }, opens: 0, clicks: 0 };
    expect(matchesSegment(c, undefined)).toBe(true);
    expect(matchesSegment({ ...c, status: "unsubscribed" }, undefined)).toBe(false);
    expect(matchesSegment(c, { tags: ["VIP"], field: { key: "Plan", value: "pro" } })).toBe(true);
    expect(matchesSegment(c, { engagement: "opened" })).toBe(false);
    expect(matchesSegment(c, { engagement: "notOpened" })).toBe(true);
    expect(segmentLabel({ tags: ["vip"], engagement: "clicked" })).toBe("tagged vip, clicked before");
  });

  it("personalizes with fallbacks", () => {
    expect(personalize("Hi {{firstName|there}}, {{field.company}} · {{email}}", { email: "a@x.test", name: "Ana Lee", fields: { company: "NW" } })).toBe("Hi Ana, NW · a@x.test");
    expect(personalize("Hi {{ firstName | there }}", { email: "a@x.test" })).toBe("Hi there");
  });

  it("renders blocks with the required footer and escapes content", () => {
    const { html, text } = renderBroadcast(
      [
        { type: "heading", text: "Hello {{firstName}}" },
        { type: "text", text: "We **shipped** <script>. See [notes](https://x.test/n)." },
        { type: "button", label: "Open", url: "https://x.test/?u={{email}}" },
        { type: "button", label: "Bad", url: "javascript:alert(1)" },
        { type: "image", url: "http://insecure.test/a.png" },
        { type: "divider" },
      ],
      { email: "a@x.test", name: "Ana" },
      { unsubscribeUrl: "https://s.test/u?t=1", postalAddress: "1 Main St\nTown", senderName: "Halcyon", preheader: "News" },
    );
    expect(html).toContain("Hello Ana");
    expect(html).toContain("<strong>shipped</strong> &lt;script&gt;");
    expect(html).toContain('href="https://x.test/n"');
    expect(html).toContain("https://x.test/?u=a@x.test");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("insecure.test");
    expect(html).toContain("1 Main St<br>Town");
    expect(html).toContain('href="https://s.test/u?t=1"');
    expect(text).toContain("Unsubscribe: https://s.test/u?t=1");
    expect(broadcastProblem({ subject: "x", blocks: [{ type: "text", text: "hi" }], postalAddress: "" })).toMatch(/postal address/);
    expect(broadcastProblem({ subject: "x", blocks: [{ type: "text", text: "hi" }], postalAddress: "1 Main" })).toBeNull();
  });
});
