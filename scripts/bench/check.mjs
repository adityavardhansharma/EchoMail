#!/usr/bin/env node
// Checks benchmark results against scripts/bench/budgets.json. Results that weren't produced are skipped (each
// benchmark needs different things: CI only runs the sanitize one).
//   pnpm bench:check            all results present
//   pnpm bench:check sanitize   only that file
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const budgets = JSON.parse(readFileSync(join(dir, "budgets.json"), "utf8"));
const only = process.argv[2];
let failed = 0;
let checked = 0;

/** Follows a dotted path; keys may themselves contain dots (benchmark names), so the longest match wins. */
function at(obj, path) {
  if (path in obj) return obj[path];
  const parts = path.split(".");
  for (let i = parts.length - 1; i > 0; i--) {
    const head = parts.slice(0, i).join(".");
    if (obj && typeof obj === "object" && head in obj) return at(obj[head], parts.slice(i).join("."));
  }
  return undefined;
}

for (const [file, limits] of Object.entries(budgets)) {
  if (file.startsWith("$") || (only && file !== only)) continue;
  const p = join(dir, "results", `${file}.json`);
  if (!existsSync(p)) {
    console.log(`- ${file}: no results, skipped`);
    continue;
  }
  const r = JSON.parse(readFileSync(p, "utf8"));
  for (const [path, max] of Object.entries(limits)) {
    const v = at(r, path);
    if (typeof v !== "number" || Number.isNaN(v)) {
      console.log(`- ${file} ${path}: not measured`);
      continue;
    }
    checked++;
    const ok = v <= max;
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${file} ${path}: ${v} (budget ${max})`);
  }
}
console.log(`${checked} checked, ${failed} over budget`);
process.exit(failed ? 1 : 0);
