import { useEffect, useRef } from "react";

export type KeyMap = Record<string, (e: KeyboardEvent) => void>;

/** Normalizes a key event to "mod+k", "shift+e", "#", "g i" style names. */
export function keyName(e: KeyboardEvent): string {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const mods = [(e.ctrlKey || e.metaKey) && "mod", e.altKey && "alt", e.shiftKey && e.key.length > 1 && "shift"].filter(Boolean);
  // Printable keys already carry shift ("#", "?", "E" → "e" with shift for Shift+E).
  if (e.key.length === 1 && e.shiftKey && /[a-z]/i.test(e.key)) mods.push("shift");
  return [...mods, k].join("+");
}

const inField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
};

/**
 * Global shortcuts with two-key sequences ("g i"). Ignored while typing, except keys
 * listed in `inFields` (like "mod+enter" or "Escape").
 */
export function useKeys(map: KeyMap, opts: { enabled?: boolean; inFields?: string[]; onPrefix?: (key: string) => void } = {}) {
  const ref = useRef(map);
  ref.current = map;
  const onPrefix = useRef(opts.onPrefix);
  onPrefix.current = opts.onPrefix;
  const prefix = useRef<{ key: string; at: number } | null>(null);
  const inFieldsKey = (opts.inFields ?? []).join("|");
  useEffect(() => {
    if (opts.enabled === false) return;
    const allowed = new Set(inFieldsKey ? inFieldsKey.split("|") : []);
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat && !["j", "k", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      const name = keyName(e);
      if (inField(e.target) && !allowed.has(name)) return;
      const m = ref.current;
      const p = prefix.current;
      if (p && Date.now() - p.at < 1200) {
        const seq = `${p.key} ${name}`;
        prefix.current = null;
        if (m[seq]) {
          e.preventDefault();
          m[seq](e);
          return;
        }
      }
      if (Object.keys(m).some((k) => k.startsWith(`${name} `))) {
        prefix.current = { key: name, at: Date.now() };
        e.preventDefault();
        onPrefix.current?.(name);
        return;
      }
      const fn = m[name];
      if (fn) {
        e.preventDefault();
        fn(e);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [opts.enabled, inFieldsKey]);
}

/**
 * setInterval that stops while the window is hidden (minimized, on another workspace) and, when it shows
 * again, runs `fn` at once and starts over. For clocks and presence heartbeats that only matter on screen.
 */
export function useVisibleInterval(fn: () => void, ms: number, active = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (id === null && !document.hidden) id = setInterval(() => ref.current(), ms);
    };
    const stop = () => {
      if (id !== null) clearInterval(id);
      id = null;
    };
    const onVisibility = () => {
      if (document.hidden) return stop();
      if (id !== null) return;
      ref.current();
      start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms, active]);
}
