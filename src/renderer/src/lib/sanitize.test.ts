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
  it("compares shown and real hosts", () => {
    expect(linkMismatch("paypal.com", "https://paypal.com.evil.io/")).toBe("paypal.com.evil.io");
    expect(linkMismatch("Click here", "https://x.io")).toBeNull();
    expect(linkMismatch("x.io", "https://www.x.io/a")).toBeNull();
    expect(linkMismatch("x.io", "https://mail.x.io/a")).toBeNull();
  });
});
