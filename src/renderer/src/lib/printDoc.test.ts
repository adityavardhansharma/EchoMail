import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { safeFileName } from "../../../shared/fileName";
import { buildPrintDoc, stripQuotedHtml } from "./printDoc";

const win = new JSDOM("").window as unknown as Window & typeof globalThis;
const msg = (over: Record<string, unknown> = {}) => ({
  from: { name: "Maya Chen", address: "maya@northwind.studio" },
  to: [{ name: "Mia", address: "mia@halcyon.studio" }],
  cc: [],
  date: Date.UTC(2026, 11, 3, 10),
  html: null,
  text: "Hello",
  attachments: [],
  ...over,
});

describe("print documents", () => {
  it("cuts Gmail, Apple and Outlook quoted history", () => {
    const doc = new win.DOMParser().parseFromString(
      `<p>New text</p><div class="gmail_quote"><div class="gmail_attr">On Tue, Maya wrote:</div><blockquote>old</blockquote></div><blockquote type="cite">older</blockquote><div id="divRplyFwdMsg">From: x</div><p>outlook old</p>`,
      "text/html",
    );
    expect(stripQuotedHtml(doc.body)).toBeGreaterThan(0);
    expect(doc.body.textContent).toBe("New text");
  });

  it("keeps the first message whole, strips quotes after it, and leaves out scripts and branding", () => {
    const { html, quotesRemoved } = buildPrintDoc(
      "Q1 launch plan",
      [
        msg({ html: `<p>Plan</p><blockquote type="cite">a forward we need</blockquote><script>alert(1)</script>` }),
        msg({ text: "Sounds good\n\nOn Tue, Maya wrote:\n> Plan", from: { address: "mia@halcyon.studio" } }),
      ],
      { hideQuotes: true, images: false, proxy: "echoimg://proxy/?u=", window: win },
    );
    expect(html).toContain("a forward we need");
    expect(html).not.toContain("&gt; Plan");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("EchoMail");
    expect(html).toContain("2 messages");
    expect(html).toContain("img-src data:;");
    expect(quotesRemoved).toBe(1);
  });

  it("lists attachments and escapes names", () => {
    const { html } = buildPrintDoc("<b>Hi</b>", [msg({ attachments: [{ filename: "plan.pdf", size: 482_133, inline: false }, { filename: "logo.png", size: 1, inline: true }] })], {
      hideQuotes: false,
      images: true,
      proxy: "echoimg://proxy/?u=",
      window: win,
    });
    expect(html).toContain("Attached: plan.pdf (471 KB)");
    expect(html).not.toContain("logo.png");
    expect(html).toContain("&lt;b&gt;Hi&lt;/b&gt;");
    expect(html).toContain("img-src data: echoimg:");
  });

  it("makes safe file names", () => {
    expect(safeFileName("Re: Q1/Q2 plan? <draft>", "pdf")).toBe("Re Q1 Q2 plan draft.pdf");
    expect(safeFileName("...", "pdf")).toBe("Email.pdf");
  });
});
