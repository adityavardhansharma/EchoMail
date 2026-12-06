// Measurement hook for scripts/bench (does nothing unless ECHOMAIL_BENCH=1).
// Signs in with ECHOMAIL_BENCH_TOKEN, then reports: time to the first window paint, time until the inbox has rows,
// j/k latency (key press → thread shown), CPU and memory of every process while idle, and quits.
import { app, type BrowserWindow } from "electron";
import { readFileSync } from "node:fs";

const started = Date.now() - Math.round(process.uptime() * 1000);
const since = () => Date.now() - started;

type Report = Record<string, unknown>;

/** Main-process boot milestones (ms since process start), only recorded while benchmarking. */
const marks: Record<string, number> = {};
export function bootMark(name: string): void {
  if (process.env.ECHOMAIL_BENCH === "1" && !(name in marks)) marks[name] = since();
}

/** Extra processes to count in the memory total (the native helper). */
let extraPids: () => number[] = () => [];
export function benchExtraPids(f: () => number[]): void {
  extraPids = f;
}

/** Proportional set size: shared pages split between the processes that map them, so the total is honest. */
function pssMB(pid: number): number | null {
  try {
    const kb = Number(/Pss:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1]);
    return Number.isFinite(kb) ? Math.round(kb / 102.4) / 10 : null;
  } catch {
    return null;
  }
}

async function evalIn<T>(win: BrowserWindow, code: string): Promise<T> {
  return win.webContents.executeJavaScript(code, true) as Promise<T>;
}

export function benchEnabled(): boolean {
  return process.env.ECHOMAIL_BENCH === "1";
}

export function benchToken(): string | null {
  return process.env.ECHOMAIL_BENCH_TOKEN || null;
}

export function runBench(win: BrowserWindow): void {
  const report: Report = {};
  win.once("ready-to-show", () => (report.firstPaintMs = since()));
  win.webContents.once("did-finish-load", async () => {
    report.loadedMs = since();
    // Inbox rows on screen.
    const rows = await evalIn<number>(
      win,
      `new Promise((res) => { const t0 = Date.now(); const tick = () => document.querySelector('[role=listbox] .r') ? res(Date.now()) : Date.now() - t0 > 30000 ? res(0) : requestAnimationFrame(tick); tick(); })`,
    );
    report.inboxRowsMs = rows ? rows - started : null;
    // Renderer milestones are wall-clock (Date.now()); make them relative to process start like the main ones.
    const r = await evalIn<Record<string, number>>(win, `window.__echoBoot ?? {}`);
    report.boot = { ...marks, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v - started])) };
    await new Promise((r) => setTimeout(r, 1500));
    // j / k: key press → the reading pane shows that thread's content (not a loading state).
    report.jkMs = await evalIn<number[]>(
      win,
      `(async () => {
        const out = [];
        const busy = () => !!document.querySelector('.pane[aria-busy]');
        for (let i = 0; i < 20; i++) {
          const key = i < 10 ? 'j' : 'k';
          const t0 = performance.now();
          document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
          await new Promise((r) => requestAnimationFrame(() => r(0)));
          await new Promise((res) => { const tick = () => !busy() ? res(0) : performance.now() - t0 > 5000 ? res(0) : requestAnimationFrame(tick); tick(); });
          out.push(Math.round((performance.now() - t0) * 10) / 10);
          await new Promise((r) => setTimeout(r, 150));
        }
        return out;
      })()`,
    );
    // Idle: let things settle, then sample CPU and memory over 10 s.
    await new Promise((r) => setTimeout(r, 5000));
    app.getAppMetrics(); // starts CPU accounting
    await new Promise((r) => setTimeout(r, 10_000));
    const m = app.getAppMetrics();
    report.processes = m.map((p) => ({ type: p.type, pssMB: pssMB(p.pid), cpuPercent: Math.round(p.cpu.percentCPUUsage * 100) / 100, wakeupsPerSec: p.cpu.idleWakeupsPerSecond, workingSetMB: Math.round(p.memory.workingSetSize / 102.4) / 10, privateMB: p.memory.privateBytes ? Math.round(p.memory.privateBytes / 102.4) / 10 : null }));
    report.totalWorkingSetMB = Math.round(m.reduce((s, p) => s + p.memory.workingSetSize, 0) / 102.4) / 10;
    const helperPss = extraPids().map(pssMB).filter((x): x is number => x !== null);
    report.helperPssMB = helperPss.reduce((a, b) => a + b, 0);
    const pss = m.map((p) => pssMB(p.pid));
    report.totalPssMB = pss.includes(null) ? null : Math.round((pss.reduce<number>((a, b) => a + (b ?? 0), 0) + (report.helperPssMB as number)) * 10) / 10;
    report.idleCpuPercent = Math.round(m.reduce((s, p) => s + p.cpu.percentCPUUsage, 0) * 100) / 100;
    report.rendererHeapMB = await evalIn<number>(win, `Math.round((performance.memory?.usedJSHeapSize ?? 0) / 104857.6) / 10`);
    process.stdout.write(`ECHOMAIL_BENCH ${JSON.stringify(report)}\n`);
    app.exit(0);
  });
}
