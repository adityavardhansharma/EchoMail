#!/usr/bin/env node
// Turns scripts/bench/results/*.json into markdown tables (before → after), for a PR description or a release note.
//   node scripts/bench/report.mjs [tag]     reads <name>.<tag>.json when a tag is given
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(fileURLToPath(new URL(".", import.meta.url)), "results");
const tag = process.argv[2];
const load = (name) => {
  const p = join(dir, `${name}${tag ? `.${tag}` : ""}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
};
const fmt = (v) => (typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : v == null ? "–" : String(v));
const change = (a, b) => (typeof a === "number" && typeof b === "number" && a !== 0 ? `${b <= a ? "−" : "+"}${Math.abs(Math.round(((b - a) / a) * 100))}%` : "");
const out = [];

function table(title, before, after, keys) {
  out.push(`### ${title}`, "", "| | Before | After | Change |", "|---|---|---|---|");
  for (const k of keys ?? Object.keys(after)) {
    if (k === "runs" || k === "raw") continue;
    out.push(`| ${k} | ${fmt(before?.[k])} | ${fmt(after?.[k])} | ${change(before?.[k], after?.[k])} |`);
  }
  out.push("");
}

const app = load("app");
if (app) for (const mode of ["warm", "cold"]) if (app[mode]) table(`App, ${mode} start (median of ${app[mode].after.runs})`, app[mode].before, app[mode].after);
const bundle = load("bundle");
if (bundle) table("Bundle (bytes)", bundle.before, bundle.after);
const sync = load("sync");
if (sync) {
  out.push(`### A burst of ${sync.burst} new emails`, "", "| Ingest | Subscriptions | KB delivered | Updates | Bytes per email | Landed in |", "|---|---|---|---|---|---|");
  for (const [k, label] of [["oneWriteEach", "one write each"], ["batchedIngest", "batched queue"]]) {
    const r = sync[k];
    if (!r) continue;
    for (const side of ["old", "new"]) out.push(`| ${label} | ${side === "old" ? "before (lists, counts, latest)" : "delta sync"} | ${fmt(r[side].kb)} | ${r[side].updates} | ${r[side].bytesPerEmail} | ${r.landedMs} ms |`);
  }
  out.push("");
}
const sanitize = load("sanitize");
if (sanitize) table("Message HTML pipeline (ms)", null, sanitize, ["htmlKB", "firstOpenP50Ms", "firstOpenP90Ms", "reopenP50Ms"]);
const mcp = load("mcp");
if (mcp) {
  out.push("### MCP server", "", "| | Initialize (ms) | PSS (MB) | Processes |", "|---|---|---|---|");
  for (const [k, v] of Object.entries(mcp)) if (k !== "at") out.push(`| ${k} | ${fmt(v.initializeMs)} | ${fmt(v.pssMB)} | ${v.processes} |`);
  out.push("");
}
console.log(out.join("\n"));
