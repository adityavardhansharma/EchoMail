// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { linkMismatch, looksLikeTracker, prepareMessageHtml } from "./sanitize";

const base = { allowRemote: false, proxy: "echoimg://proxy/?u=", inline: {} as Record<string, string> };

describe("mail HTML", () => {
  it("removes scripts, handlers, forms, embeds and javascript: links", () => {
    const r = prepareMessageHtml(
      `<p onclick="x()">Hi</p><script>alert(1)</script><form action="https://evil"><input name=a></form><iframe src="https://x"></iframe><object data="x"></object><a href="javascript:alert(1)">click</a><svg onload="x()"></svg>`,
      base,
    );
    expect(r.doc).not.toMatch(/<script|onclick|<form|<input|<iframe|<object|javascript:|<svg|onload/i);
    expect(r.doc).toContain("<p>Hi</p>");
  });

  it("holds remote images, drops trackers, and counts both", () => {
    const r = prepareMessageHtml(`<img src="https://cdn.x.io/hero.png" width="600"><img src="https://x.io/o.gif" width="1" height="1"><img src="https://list-manage.com/track/open.php?u=1">`, base);
    expect(r.trackers).toBe(2);
    expect(r.heldImages).toBe(1);
    expect(r.doc).not.toContain("cdn.x.io");
    expect(r.doc).toContain("data-held");
  });

  it("loads allowed images through the proxy only", () => {
    const r = prepareMessageHtml(`<img src="https://cdn.x.io/hero.png"><div style="background:url('https://cdn.x.io/bg.png')">x</div>`, { ...base, allowRemote: true });
    expect(r.doc).toContain(`echoimg://proxy/?u=${encodeURIComponent("https://cdn.x.io/hero.png")}`);
    expect(r.doc).toContain(`url(&quot;echoimg://proxy/?u=${encodeURIComponent("https://cdn.x.io/bg.png")}&quot;)`);
    expect(r.doc).toMatch(/img-src data: echoimg:/);
  });

  it("swaps cid: images for signed links and allows their origin", () => {
    const r = prepareMessageHtml(`<img src="cid:img001"><img src="cid:missing">`, { ...base, inline: { img001: "https://acc.r2.cloudflarestorage.com/b/k?sig=1" } });
    expect(r.doc).toContain('src="https://acc.r2.cloudflarestorage.com/b/k?sig=1"');
    expect(r.doc).not.toContain("cid:missing");
    expect(r.doc).toContain("img-src data: https://acc.r2.cloudflarestorage.com");
  });

  it("shows the real destination on links and flags mismatches", () => {
    const r = prepareMessageHtml(`<a href="https://evil.example/login">www.mybank.com</a> <a href="https://docs.x.io/a">docs.x.io</a>`, base);
    expect(r.mismatchedLinks).toBe(1);
    expect(r.doc).toContain('title="Careful: this link goes to evil.example');
    expect(r.doc).toContain('title="https://docs.x.io/a"');
    expect(r.doc).toContain('target="_blank"');
  });

  it("keeps the stylesheet from the mail's head", () => {
    const r = prepareMessageHtml(`<html><head><style>.c{color:red}</style></head><body><div class="c">x</div></body></html>`, base);
    expect(r.doc).toContain(".c{color:red}");
  });

  it("strips remote CSS imports and urls in style blocks", () => {
    const r = prepareMessageHtml(`<style>@import url(https://x.io/a.css); .a{background:url(https://x.io/t.png)}</style><p class="a">x</p>`, base);
    expect(r.doc).not.toContain("x.io");
  });
});

describe("heuristics", () => {
  it("spots tracking pixels", () => {
    expect(looksLikeTracker({ src: "https://a.io/x.png", width: "1", height: "1" })).toBe(true);
    expect(looksLikeTracker({ src: "https://a.io/x.png", style: "display:none" })).toBe(true);
    expect(looksLikeTracker({ src: "https://a.io/wf/open?x=1" })).toBe(true);
    expect(looksLikeTracker({ src: "https://a.io/logo.png", width: "120" })).toBe(false);
  });

  it("blocks CSS background-image trackers and decodes CSS escapes", () => {
    const r1 = prepareMessageHtml(`<table><tr><td style="background:url(https://track.x.com/o.gif);width:1px"></td></tr></table>`, { ...base, allowRemote: true });
    expect(r1.trackers).toBe(1);
    expect(r1.doc).not.toContain("echoimg://");

    const r2 = prepareMessageHtml(`<div style="background:u\\72l(https://x.com/a.png)">x</div>`, base);
    expect(r2.doc).not.toContain("https://x.com/a.png");
    expect(r2.heldImages).toBe(1);
  });
  it("compares shown and real hosts", () => {
    expect(linkMismatch("paypal.com", "https://paypal.com.evil.io/")).toBe("paypal.com.evil.io");
    expect(linkMismatch("Click here", "https://x.io")).toBeNull();
    expect(linkMismatch("x.io", "https://www.x.io/a")).toBeNull();
    expect(linkMismatch("x.io", "https://mail.x.io/a")).toBeNull();
  });

  describe("app colors for undesigned mail", () => {
    const palette = { bg: "#131315", ink: "#ededef", soft: "#a0a0a8", faint: "#7d7d86", line: "#33333a", dark: true };
    it("draws person-to-person mail in the app's colors", () => {
      const r = prepareMessageHtml(`<div style="font-family:system-ui;font-size:14px"><p>Hi,</p><p>Sent <span style="color:#222">via</span> EchoMail</p></div>`, { ...base, palette });
      expect(r.adaptive).toBe(true);
      expect(r.doc).toContain("background:#131315");
      expect(r.doc).toContain("color-scheme:dark");
      expect(r.doc).not.toContain("background:#fff");
    });
    it("keeps designed mail on the light page it was made for", () => {
      for (const html of [`<table width="600"><tr><td>Sale</td></tr></table>`, `<table><tr><td bgcolor="#f4f4f4">x</td></tr></table>`, `<div style="background-color:#fff">x</div>`, `<p class="x">x</p><style>.x{background:#eee}</style>`]) {
        const r = prepareMessageHtml(html, { ...base, palette, darken: false });
        expect(r.adaptive, html).toBe(false);
        expect(r.doc).toContain("background:#fff");
      }
    });
    it("recolors designed mail for a dark app, unless asked for the original", () => {
      const html = `<table width="600" bgcolor="#ffffff"><tr><td style="color:#111;background-color:#f4f4f4">Code</td></tr></table>`;
      const r = prepareMessageHtml(html, { ...base, palette });
      expect(r.darkened).toBe("auto");
      expect(r.doc).not.toContain('bgcolor="#ffffff"');
      expect(r.doc).not.toContain("color:#111;");
      expect(r.doc).toContain("color-scheme:dark");
      const o = prepareMessageHtml(html, { ...base, palette, darken: false });
      expect(o.darkened).toBeNull();
      expect(o.doc).toContain('bgcolor="#ffffff"');
      expect(o.doc).toContain("background:#fff");
    });
    it("lets mail with its own dark styles use them", () => {
      const r = prepareMessageHtml(`<style>.c{background:#fff}@media (prefers-color-scheme: dark){.c{background:#000}}</style><div class="c">x</div>`, { ...base, palette });
      expect(r.darkened).toBe("own");
      expect(r.doc).toContain("color-scheme:light dark");
      expect(r.doc).toContain(".c{background:#fff}");
    });
    it("keeps designed mail light when the app is light", () => {
      const r = prepareMessageHtml(`<table width="600"><tr><td>x</td></tr></table>`, { ...base, palette: { ...palette, dark: false } });
      expect(r.darkened).toBeNull();
      expect(r.doc).toContain("background:#fff");
    });
    it("ignores transparent backgrounds, and stays light without a palette", () => {
      expect(prepareMessageHtml(`<div style="background:transparent">x</div>`, { ...base, palette }).adaptive).toBe(true);
      expect(prepareMessageHtml(`<p>x</p>`, base).adaptive).toBe(false);
    });
  });
});
