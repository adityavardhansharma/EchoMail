// The app's motion, in one place. Short, decelerating, transform and opacity only, interrupted rather than queued.
import { useLayoutEffect, useRef, type RefObject } from "react";

export const EASE_OUT = "cubic-bezier(.16, 1, .3, 1)";
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The reading pane taking a new item: it settles in from the side it came from (6 px and a fade from 55%), so it
 * reads as the next item rather than a page swap. The content is there and legible from the first frame; the next
 * j/k cancels this one instead of waiting for it. Runs before paint, after the scroll has been reset to the top.
 * With reduced motion: the fade only, shorter.
 */
export function usePaneEntrance(ref: RefObject<HTMLElement | null>, key: unknown, direction: -1 | 0 | 1): void {
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTo({ top: 0 });
    running.current?.cancel();
    const still = reduced();
    const from = still || !direction ? "none" : `translateY(${direction * 6}px)`;
    running.current = el.animate([{ opacity: 0.55, transform: from }, { opacity: 1, transform: "none" }], { duration: still ? 90 : 170, easing: EASE_OUT });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
