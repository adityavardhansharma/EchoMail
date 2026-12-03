// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { darkenColor, darkenCss, darkenTree, hasOwnDarkMode, lightness } from "./darken";

const base = { bgL: lightness("#131315")!, inkL: lightness("#ededef")! };

describe("dark remapping", () => {
  it("turns white backgrounds into the app sheet and black text into ink", () => {
    expect(lightness(darkenColor("#ffffff", "bg", base))!).toBeCloseTo(base.bgL, 2);
    expect(lightness(darkenColor("black", "text", base))!).toBeCloseTo(base.inkL, 2);
  });
  it("keeps light greys a step above the sheet, in order", () => {
    const l = (c: string) => lightness(darkenColor(c, "bg", base))!;
    expect(l("#f4f4f4")).toBeGreaterThan(l("#ffffff"));
    expect(l("#e0e0e0")).toBeGreaterThan(l("#f4f4f4"));
    expect(l("#e0e0e0")).toBeLessThan(0.3);
  });
  it("leaves colors that already work on dark alone", () => {
    expect(darkenColor("#1a1a1a", "bg", base)).toBe("#1a1a1a");
    expect(darkenColor("#ffffff", "text", base)).toBe("#ffffff");
    expect(darkenColor("transparent", "bg", base)).toBe("transparent");
  });
  it("lifts dark colored text but keeps its hue", () => {
    const out = darkenColor("#1d4ed8", "text", base);
    expect(lightness(out)!).toBeGreaterThan(0.6);
    expect(out).toMatch(/^#[0-9a-f]{6}$/);
  });
  it("lifts saturated mid-tone text that would be dim on dark", () => {
    expect(lightness(darkenColor("#2b3bd6", "text", base))!).toBeGreaterThanOrEqual(0.67);
  });
  it("keeps dark text on a bright button that stays bright", () => {
    const body = document.createElement("div");
    body.innerHTML = `<table style="background:#ffffff"><tr><td><a style="background:#00d66f;color:#011e0f">Go</a><span style="color:#011e0f">x</span></td></tr></table>`;
    darkenTree(body, base);
    expect(body.querySelector("a")!.getAttribute("style")).toBe("background:#00d66f;color:#011e0f");
    expect(body.querySelector("span")!.getAttribute("style")).not.toContain("#011e0f");
  });
  it("keeps alpha", () => {
    expect(darkenColor("rgba(255,255,255,0.5)", "bg", base)).toMatch(/^rgba\(\d+,\d+,\d+,0\.5\)$/);
  });
  it("rewrites only color declarations, never selectors or urls", () => {
    const css = `.white:hover{color:#000;background:#fff url("echoimg://x?u=%23fff");border:1px solid #ddd;width:600px}`;
    const out = darkenCss(css, base);
    expect(out).toContain(".white:hover{");
    expect(out).toContain('url("echoimg://x?u=%23fff")');
    expect(out).not.toMatch(/color:#000[;}]/);
    expect(out).not.toMatch(/background:#fff /);
    expect(out).toContain("width:600px");
  });
  it("spots mail with its own dark mode", () => {
    expect(hasOwnDarkMode(`<style>@media (prefers-color-scheme: dark){.a{color:#fff}}</style>`)).toBe(true);
    expect(hasOwnDarkMode(`<style>.a{color:#fff}</style>`)).toBe(false);
  });
});
