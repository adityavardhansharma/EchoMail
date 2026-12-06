#!/usr/bin/env node
// How long an installed EchoMail takes from launch to a loaded, visible window: what a click on the icon costs.
// `pnpm bench` runs the unpacked build, so it never sees what the install adds (an AppImage unpacks Electron on
// every launch, ~1.5 s). This runs the real thing:
//   pnpm bench:launch [command] [runs]    e.g. pnpm bench:launch /usr/bin/echomail 5
//                                              pnpm bench:launch ~/Applications/EchoMail-x86_64.AppImage
// Each run uses a fresh throwaway profile (signed out, so your own session and data are never touched), and quits
// the app afterwards. Times: process start → page loaded and visible. Results: scripts/bench/results/launch.json.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const cmd = process.argv[2] ?? (process.platform === "linux" ? "/usr/bin/echomail" : process.platform === "darwin" ? "/Applications/EchoMail.app/Contents/MacOS/EchoMail" : "EchoMail.exe");
const runs = Number(process.argv[3] ?? 5);
const PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageReady(deadline) {
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === "page" && t.url.includes("index.html"));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
        const ok = await new Promise((res) => {
          ws.onmessage = (m) => res(JSON.parse(m.data).result?.result?.value === true);
          ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `document.readyState === "complete" && document.visibilityState === "visible" && !!document.querySelector("#root > *")`, returnByValue: true } }));
        });
        ws.close();
        if (ok) return true;
      }
    } catch {
      /* not up yet */
    }
    await sleep(10);
  }
  return false;
}

const times = [];
for (let i = 0; i < runs; i++) {
  const profile = mkdtempSync(join(tmpdir(), "echomail-launch-"));
  const t0 = performance.now();
  const p = spawn(cmd, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`], { stdio: "ignore" });
  const ok = await pageReady(Date.now() + 20_000);
  const ms = Math.round(performance.now() - t0);
  p.kill();
  await new Promise((r) => (p.exitCode !== null ? r() : p.once("exit", r)));
  rmSync(profile, { recursive: true, force: true });
  if (!ok) throw new Error(`${cmd} didn't show a window within 20 s`);
  times.push(ms);
  console.log(`run ${i + 1}: ${ms} ms`);
  await sleep(500);
}
const sorted = [...times].sort((a, b) => a - b);
const result = { at: new Date().toISOString(), command: cmd, runs: times, medianMs: sorted[Math.floor(sorted.length / 2)], bestMs: sorted[0] };
mkdirSync(join(root, "scripts/bench/results"), { recursive: true });
writeFileSync(join(root, "scripts/bench/results/launch.json"), JSON.stringify(result, null, 2));
console.log(`median ${result.medianMs} ms, best ${result.bestMs} ms`);
