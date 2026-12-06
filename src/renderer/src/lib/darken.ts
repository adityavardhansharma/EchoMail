// Dark-mode color remapping for mail that was designed for a light page and ships no dark styles of its own.
// Like the big clients do it: light backgrounds go dark, dark text goes light, hues are kept, and colors that
// already work on dark (saturated buttons, white text on them) are left alone.

type Rgba = { r: number; g: number; b: number; a: number };
type Role = "bg" | "text" | "border";

const NAMED: Record<string, string> = {
  white: "#ffffff", black: "#000000", whitesmoke: "#f5f5f5", gainsboro: "#dcdcdc", lightgray: "#d3d3d3", lightgrey: "#d3d3d3",
  silver: "#c0c0c0", gray: "#808080", grey: "#808080", darkgray: "#a9a9a9", darkgrey: "#a9a9a9", dimgray: "#696969", dimgrey: "#696969",
  snow: "#fffafa", ivory: "#fffff0", ghostwhite: "#f8f8ff", aliceblue: "#f0f8ff", azure: "#f0ffff", mintcream: "#f5fffa",
  seashell: "#fff5ee", linen: "#faf0e6", floralwhite: "#fffaf0", oldlace: "#fdf5e6", beige: "#f5f5dc", navy: "#000080",
};

const TOKEN = new RegExp(`url\\([^)]*\\)|#[0-9a-f]{3,8}\\b|rgba?\\([^)]*\\)|\\b(?:${Object.keys(NAMED).join("|")})\\b`, "gi");

function parse(c: string): Rgba | null {
  const s = c.trim().toLowerCase();
  const hex = (NAMED[s] ?? s).match(/^#([0-9a-f]{3,8})$/)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((h) => h + h).join("") : hex;
    if (full.length !== 6 && full.length !== 8) return null;
    const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = s.match(/^rgba?\(([^)]*)\)$/)?.[1];
  if (!fn) return null;
  const parts = fn.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const ch = (p: string) => (p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p));
  const [r, g, b] = parts.slice(0, 3).map(ch);
  const a = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
  return { r, g, b, a };
}

function toHsl({ r, g, b }: Rgba): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number, a: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const q = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - q * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  const hex = [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, "0")).join("");
  return a < 1 ? `rgba(${f(0)},${f(8)},${f(4)},${+a.toFixed(3)})` : `#${hex}`;
}

/** Lightness of a CSS color (0–1), or null if it can't be read. */
export function lightness(c: string): number | null {
  const p = parse(c);
  return p ? toHsl(p)[2] : null;
}

export type DarkBase = { bgL: number; inkL: number };

/** One color, remapped for its role. Colors already fine on dark come back unchanged. */
/** Mail repeats the same few colors hundreds of times: each is worked out once per role and base. */
const colorMemo = new Map<string, string>();

export function darkenColor(c: string, role: Role, base: DarkBase): string {
  const key = `${role}|${base.bgL}|${base.inkL}|${c}`;
  let v = colorMemo.get(key);
  if (v === undefined) {
    if (colorMemo.size > 4096) colorMemo.clear();
    colorMemo.set(key, (v = darkenColorUncached(c, role, base)));
  }
  return v;
}

function darkenColorUncached(c: string, role: Role, base: DarkBase): string {
  const p = parse(c);
  if (!p || p.a === 0) return c;
  const [h, s, l] = toHsl(p);
  if (role === "text") {
    // Black/grey → toward the app's ink. Colored text (links, codes, labels) keeps its hue but is lifted until it reads on dark.
    const colored = s > 0.25 && l > 0.08 && l < 0.92;
    if (colored) return l >= 0.66 ? c : fromHsl(h, Math.min(s, 0.85), Math.max(0.68, base.inkL - l * 0.6), p.a);
    return l >= 0.5 ? c : fromHsl(h, s, base.inkL - l * 0.6, p.a);
  }
  if (l <= 0.5) return c;
  // White → the app's sheet; light greys/pastels land a little above it so the layout's layers survive.
  const lift = role === "border" ? 0.09 : 0;
  return fromHsl(h, s * 0.75, base.bgL + lift + (1 - l) * 0.55, p.a);
}

function roleOf(prop: string): Role | null {
  const p = prop.trim().toLowerCase();
  if (p === "color" || p === "text-decoration-color" || p === "-webkit-text-fill-color") return "text";
  if (p.startsWith("background")) return "bg";
  if (p.startsWith("border") || p.startsWith("outline") || p === "column-rule-color" || p === "box-shadow") return "border";
  return null;
}

export function darkenValue(value: string, role: Role, base: DarkBase): string {
  return value.replace(TOKEN, (m) => (m.toLowerCase().startsWith("url(") ? m : darkenColor(m, role, base)));
}

/** Rewrites the color declarations in a style attribute or a stylesheet. Selectors and other properties are untouched. */
export function darkenCss(css: string, base: DarkBase, skip: Role[] = []): string {
  return css.replace(/([a-z-]+)(\s*:\s*)([^;{}]+)/gi, (m, prop: string, sep: string, value: string) => {
    const role = roleOf(prop);
    return role && !skip.includes(role) ? `${prop}${sep}${darkenValue(value, role, base)}` : m;
  });
}

const INLINE_BG = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i;

/** The background an element sits on, as the mail set it inline (its own or the nearest ancestor's). */
/** An element's own inline background, if it sets one. */
function ownSurface(e: Element): string | null {
  const inline = (e.getAttribute("style") ?? "").match(INLINE_BG)?.[1];
  const color = inline?.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b[a-z]+\b/i)?.[0];
  const c = color && lightness(color) !== null ? color : e.getAttribute("bgcolor");
  return c && lightness(c) !== null && !/^(transparent)$/i.test(c) ? c : null;
}

/**
 * The background an element sits on (its own or the nearest ancestor's). Memoized per element: a whole tree costs
 * one look at each element instead of a walk to the top for every one.
 */
function surface(el: Element | null, stop: Element, memo: Map<Element, string | null>): string | null {
  // Iterative (deeply nested mail mustn't overflow the stack): walk up to the first element with a known or own
  // background, then record the answer for every element passed on the way.
  const path: Element[] = [];
  let found: string | null = null;
  for (let e = el; e && e !== stop.parentElement; e = e.parentElement) {
    const known = memo.get(e);
    if (known !== undefined) {
      found = known;
      break;
    }
    path.push(e);
    const own = ownSurface(e);
    if (own) {
      found = own;
      break;
    }
  }
  for (const e of path) memo.set(e, found);
  return found;
}

/**
 * A surface that stays as it is on dark (a bright brand button) and is light enough that its own text was chosen
 * to be dark: that text must stay dark too, or it ends up light-on-bright.
 */
function onKeptSurface(el: Element, body: Element, base: DarkBase, memo: Map<Element, string | null>): boolean {
  const bg = surface(el, body, memo);
  return !!bg && darkenColor(bg, "bg", base) === bg && (lightness(bg) ?? 0) > 0.35;
}

/** Remaps every color the mail sets: style attributes, stylesheets, and the old bgcolor / font color attributes. */
export function darkenTree(body: HTMLElement, base: DarkBase): void {
  // Decide which text keeps its color before any background is rewritten.
  const memo = new Map<Element, string | null>();
  const keepText = new Set<Element>(Array.from(body.querySelectorAll("[style],font[color]")).filter((el) => onKeptSurface(el, body, base, memo)));
  for (const el of Array.from(body.querySelectorAll("[style]"))) {
    const css = el.getAttribute("style") ?? "";
    el.setAttribute("style", keepText.has(el) ? darkenCss(css, base, ["text"]) : darkenCss(css, base));
  }
  for (const st of Array.from(body.querySelectorAll("style"))) st.textContent = darkenCss(st.textContent ?? "", base);
  for (const el of Array.from(body.querySelectorAll("[bgcolor]"))) el.setAttribute("bgcolor", darkenColor(el.getAttribute("bgcolor") ?? "", "bg", base));
  for (const el of Array.from(body.querySelectorAll("font[color]"))) {
    if (!keepText.has(el)) el.setAttribute("color", darkenColor(el.getAttribute("color") ?? "", "text", base));
  }
}

/** The mail brings its own dark design (a prefers-color-scheme: dark block), so it should be left to use it. */
export function hasOwnDarkMode(html: string): boolean {
  return /prefers-color-scheme\s*:\s*dark/i.test(html);
}
