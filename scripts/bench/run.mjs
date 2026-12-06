#!/usr/bin/env node
// Before/after numbers for the perf work. Everything runs on this machine against the local Convex backend.
//   pnpm bench               all of it
//   pnpm bench convex|sync|sanitize|mcp|app|bundle
// The "before" side is `main` built in a temporary worktree (git worktree add), measured the same way.
// Needs: the local backend (CONVEX_AGENT_MODE=anonymous pnpm exec convex dev) with ECHOMAIL_BENCH=1 set on it,
// Go, and a desktop session for the app benchmark (it opens a window for ~30 s).
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(root, "scripts", "bench", "results");
mkdirSync(OUT, { recursive: true });
const LOCAL = "http://127.0.0.1:3210";
const localEnv = { ...process.env, CONVEX_AGENT_MODE: "anonymous", CONVEX_DEPLOYMENT: "anonymous:anonymous-agent" };
const which = process.argv[2] ?? "all";
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const save = (name, v) => writeFileSync(join(OUT, `${name}${process.env.BENCH_TAG ? `.${process.env.BENCH_TAG}` : ""}.json`), JSON.stringify({ at: new Date().toISOString(), ...v }, null, 2));

/** `main` checked out and built next to us, reusing our node_modules. */
let baseline = null;
function baselineTree() {
  if (baseline) return baseline;
  // BENCH_BASE=<dir>: compare against a snapshot of the tree (e.g. before a pass) instead of `main`.
  if (process.env.BENCH_BASE) return (baseline = process.env.BENCH_BASE);
  // Inside the repo (git-ignored), so module resolution finds our node_modules by walking up: no symlink, which
  // tools can resolve through and clobber.
  const dir = join(root, ".bench", `main-${process.pid}`);
  mkdirSync(join(root, ".bench"), { recursive: true });
  sh("git", ["worktree", "add", "--detach", dir, "main"]);
  // Same measurement hook on both sides (main didn't have one).
  copyFileSync(join(root, "src/main/bench.ts"), join(dir, "src/main/bench.ts"));
  const idx = join(dir, "src/main/index.ts");
  let s = readFileSync(idx, "utf8");
  s = s.replace('import { printPaper, saveAsPdf } from "./print";', 'import { printPaper, saveAsPdf } from "./print";\nimport { benchEnabled, benchToken, runBench } from "./bench";');
  s = s.replace("  createWindow();\n  setupQuickAlias", "  if (benchEnabled() && benchToken()) setSession(benchToken()!);\n  const win = createWindow();\n  if (benchEnabled()) runBench(win);\n  setupQuickAlias");
  writeFileSync(idx, s);
  process.on("exit", () => {
    try {
      execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: root });
    } catch {
      /* best effort */
    }
  });
  baseline = dir;
  return dir;
}

function build(dir) {
  sh("pnpm", ["exec", "electron-vite", "build"], { cwd: dir, env: { ...process.env, RENDERER_VITE_CONVEX_URL: LOCAL, VITE_CONVEX_URL: LOCAL } });
}

// ---------------- convex ----------------
/** The backend benchmarks (vitest files in scripts/bench); `only` picks one file by name. */
function convex(only) {
  const keys = JSON.parse(sh("pnpm", ["exec", "convex", "env", "get", "ENCRYPTION_KEYS"], { env: localEnv }));
  sh("pnpm", ["exec", "vitest", "run", "--config", "scripts/bench/vitest.config.ts", ...(only ? [only] : [])], {
    stdio: "inherit",
    env: { ...localEnv, CONVEX_TEST_URL: LOCAL, TEST_ENCRYPTION_KEY: keys["1"] },
  });
}

// ---------------- bundle ----------------
/** JS a page loads at start: its entry script and the chunks it preloads, read from the built HTML. */
function pageJs(dir, page) {
  const html = join(dir, "out/renderer", `${page}.html`);
  if (!existsSync(html)) return null;
  const refs = [...readFileSync(html, "utf8").matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  return [...new Set(refs)].map((r) => join(dir, "out/renderer", r));
}
function bundleOf(dir) {
  const assets = join(dir, "out/renderer/assets");
  const files = readdirSync(assets).filter((f) => f.endsWith(".js"));
  const size = (p) => statSync(p).size;
  const gz = (p) => gzipSync(readFileSync(p)).length;
  const main = pageJs(dir, "index") ?? [];
  // Before the compose page existed, the mail window also loaded Shell as a chunk right after start.
  const shell = files.find((f) => /^Shell-/.test(f));
  if (shell) main.push(join(assets, shell));
  const compose = pageJs(dir, "compose") ?? pageJs(dir, "index") ?? [];
  return {
    totalJs: files.reduce((s, f) => s + size(join(assets, f)), 0),
    mainWindowJs: main.reduce((s, p) => s + size(p), 0),
    mainWindowJsGzip: main.reduce((s, p) => s + gz(p), 0),
    composeWindowJs: compose.reduce((s, p) => s + size(p), 0),
    chunks: files.length,
  };
}
function bundle() {
  build(root);
  const after = bundleOf(root);
  const b = baselineTree();
  build(b);
  const before = bundleOf(b);
  save("bundle", { before, after });
  console.table({ before, after });
}

// ---------------- mcp ----------------
function pss(pids) {
  let kb = 0;
  for (const p of pids) {
    try {
      kb += Number(/Pss:\s+(\d+)/.exec(readFileSync(`/proc/${p}/smaps_rollup`, "utf8"))[1]);
    } catch {
      /* gone */
    }
  }
  return Math.round(kb / 102.4) / 10;
}
function tree(pid) {
  const all = [pid];
  for (let i = 0; i < all.length; i++) {
    try {
      for (const c of readFileSync(`/proc/${all[i]}/task/${all[i]}/children`, "utf8").trim().split(/\s+/).filter(Boolean)) all.push(Number(c));
    } catch {
      /* gone */
    }
  }
  return all;
}
async function mcpOnce(cmd, args) {
  const env = { ...process.env, ECHOMAIL_AGENT_KEY: "emk_benchbenchbenchbenchbench", ECHOMAIL_CONVEX_URL: "http://127.0.0.1:9" };
  const p = spawn(cmd, args, { cwd: root, env, stdio: ["pipe", "pipe", "ignore"] });
  const t0 = performance.now();
  let buf = "";
  const replied = new Promise((res) => p.stdout.on("data", (d) => ((buf += d), buf.includes('"id":1') && res(performance.now() - t0))));
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } } }) + "\n");
  const ms = await Promise.race([replied, new Promise((r) => setTimeout(() => r(NaN), 15000))]);
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  await new Promise((r) => setTimeout(r, 3000));
  const pids = tree(p.pid);
  const mem = pss(pids);
  p.stdin.end();
  for (const x of pids.reverse()) {
    try {
      process.kill(x);
    } catch {
      /* gone */
    }
  }
  return { ms, pssMB: mem, processes: pids.length };
}
async function mcp() {
  sh("node", ["scripts/build-helper.mjs"]);
  build(root);
  const electron = join(root, "node_modules/electron/dist/electron");
  const runs = {
    "electron --mcp (0.3.x packaged path)": [electron, ["out/main/index.js", "--mcp", "--no-helper-mcp"]],
    "node out/main/mcp.js": ["node", ["out/main/mcp.js"]],
    "echomail-helper mcp (Go)": [join(root, "helper/bin/echomail-helper"), ["mcp"]],
  };
  const out = {};
  for (const [name, [cmd, args]] of Object.entries(runs)) {
    const xs = [];
    for (let i = 0; i < 5; i++) xs.push(await mcpOnce(cmd, args));
    out[name] = { initializeMs: Math.round(median(xs.map((x) => x.ms)) * 10) / 10, pssMB: median(xs.map((x) => x.pssMB)), processes: xs[0].processes };
  }
  save("mcp", out);
  console.table(out);
}

// ---------------- app ----------------
/**
 * One launch. `userData` reused across launches is a warm start (the profile, the helper's caches and the thread
 * store on disk are there, as for anyone opening the app the second time); a fresh one is a cold start.
 */
function appOnce(dir, token, userData) {
  return new Promise((resolve) => {
    const electron = join(root, "node_modules/electron/dist/electron");
    const env = { ...process.env, ECHOMAIL_BENCH: "1", ECHOMAIL_BENCH_TOKEN: token };
    // Launched by directory (as `electron .` in dev), so the app path is the project and the helper is found.
    const p = spawn(electron, [dir, `--user-data-dir=${userData}`], { cwd: dir, env, stdio: ["ignore", "pipe", "inherit"] });
    let buf = "";
    let finished = false;
    const done = (v) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        process.kill(p.pid);
      } catch {
        /* exited */
      }
      setTimeout(() => resolve(v), 2500); // Electron may still be writing its profile for a moment
    };
    const timer = setTimeout(() => done(null), 90_000);
    p.stdout.on("data", (d) => {
      buf += d;
      const m = /ECHOMAIL_BENCH (\{.*\})/.exec(buf);
      if (m) done(JSON.parse(m[1]));
    });
    p.on("exit", () => done(/ECHOMAIL_BENCH (\{.*\})/.exec(buf) ? JSON.parse(/ECHOMAIL_BENCH (\{.*\})/.exec(buf)[1]) : null));
  });
}
const pct = (xs, p) => (xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] * 10) / 10 : NaN);
const BOOT = ["whenReady", "windowCreated", "sessionInitialAnswered", "jsStart", "shellRender", "wsConnected", "storeFromDisk", "storeFromServer", "firstList", "helperReady"];
function summarize(runs) {
  const ok = runs.filter(Boolean);
  const pick = (f) => Math.round(median(ok.map(f)) * 10) / 10;
  const jk = ok.flatMap((r) => r.jkMs);
  const rows = ok.map((r) => r.inboxRowsMs).filter((x) => x != null);
  return {
    runs: ok.length,
    firstPaintMs: pick((r) => r.firstPaintMs),
    inboxRowsMs: pick((r) => r.inboxRowsMs ?? NaN),
    inboxRowsP90Ms: pct(rows, 0.9),
    jkMedianMs: pct(jk, 0.5),
    jkP90Ms: pct(jk, 0.9),
    jkP99Ms: pct(jk, 0.99),
    totalPssMB: pick((r) => r.totalPssMB ?? NaN),
    totalWorkingSetMB: pick((r) => r.totalWorkingSetMB),
    ...Object.fromEntries(BOOT.map((k) => [`boot.${k}`, pick((r) => r.boot?.[k] ?? NaN)])),
    idleCpuPercent: pick((r) => r.idleCpuPercent),
    idleWakeupsPerSec: pick((r) => (r.processes ?? []).reduce((s, p) => s + (p.wakeupsPerSec ?? 0), 0)),
    rendererHeapMB: pick((r) => r.rendererHeapMB),
    helperPssMB: pick((r) => r.helperPssMB ?? NaN),
    // Memory by process type (median PSS), to see where it goes: Browser, GPU, Utility (network), Tab.
    ...Object.fromEntries(
      [...new Set(ok.flatMap((r) => (r.processes ?? []).map((p) => p.type)))].map((t) => [
        `pss.${t}`,
        pick((r) => (r.processes ?? []).filter((p) => p.type === t).reduce((s, p) => s + (p.pssMB ?? 0), 0)),
      ]),
    ),
  };
}
async function app() {
  const session = JSON.parse(readFileSync(join(OUT, ".session.json"), "utf8"));
  sh("node", ["scripts/build-helper.mjs"]);
  build(root);
  const b = baselineTree();
  build(b);
  if (existsSync(join(b, "scripts/build-helper.mjs"))) sh("node", [join(b, "scripts/build-helper.mjs")]);
  const n = Number(process.env.BENCH_RUNS ?? 3);
  const out = {};
  for (const mode of ["cold", "warm"]) {
    const before = [];
    const after = [];
    const keep = { before: mkdtempSync(join(tmpdir(), "echomail-bench-ud-")), after: mkdtempSync(join(tmpdir(), "echomail-bench-ud-")) };
    if (mode === "warm") {
      // One launch to fill the profile and caches, not measured.
      await appOnce(b, session.sessionToken, keep.before);
      await appOnce(root, session.sessionToken, keep.after);
    }
    for (let i = 0; i < n; i++) {
      // Interleaved, so drift on the machine hits both sides alike.
      const ud = (side) => (mode === "warm" ? keep[side] : mkdtempSync(join(tmpdir(), "echomail-bench-ud-")));
      const bud = ud("before");
      before.push(await appOnce(b, session.sessionToken, bud));
      if (mode === "cold") rmSync(bud, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      const aud = ud("after");
      after.push(await appOnce(root, session.sessionToken, aud));
      if (mode === "cold") rmSync(aud, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    for (const d of Object.values(keep)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    out[mode] = { before: summarize(before), after: summarize(after), raw: { before, after } };
    console.log(`\n${mode} start`);
    console.table({ before: out[mode].before, after: out[mode].after });
  }
  save("app", out);
}

if (which === "all" || which === "convex") convex();
else if (which === "sync") convex("sync.bench");
// No backend needed (jsdom): also run in CI.
if (which === "all" || which === "sanitize") sh("pnpm", ["exec", "vitest", "run", "--config", "scripts/bench/vitest.config.ts", "sanitize.bench"], { stdio: "inherit" });
if (which === "all" || which === "bundle") bundle();
if (which === "all" || which === "mcp") await mcp();
if (which === "all" || which === "app") await app();
if (existsSync(join(OUT, "convex.json"))) console.log(`results in ${OUT}`);
