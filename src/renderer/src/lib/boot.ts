// Boot milestones (wall-clock ms) read by the benchmark hook in src/main/bench.ts. A handful of numbers: cheap
// enough to always record. Imported first by the entry modules so `jsStart` is when our code began running.
declare global {
  interface Window {
    __echoBoot?: Record<string, number>;
  }
}

const marks: Record<string, number> = typeof window !== "undefined" ? (window.__echoBoot ??= {}) : {};
marks.jsStart ??= Date.now();

export function bootMark(name: string): void {
  marks[name] ??= Date.now();
}
