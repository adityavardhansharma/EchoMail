#!/usr/bin/env node
// The Convex functions the native helper calls over HTTP, described as OpenAPI (helper/openapi/convex-spec.yaml).
//   pnpm openapi           regenerate from the configured deployment (the local backend while developing)
//   pnpm openapi --check   CI: every Convex path the Go code calls is in the committed spec
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const spec = join(root, "helper", "openapi", "convex-spec.yaml");

function goFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "testdata" && name !== "bin") out.push(...goFiles(p));
    } else if (name.endsWith(".go") && !name.endsWith("_test.go")) out.push(p);
  }
  return out;
}

if (process.argv.includes("--check")) {
  const yaml = readFileSync(spec, "utf8");
  const called = new Set();
  for (const f of goFiles(join(root, "helper")))
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const code = line.replace(/\/\/.*$/, ""); // comments don't call anything
      for (const m of code.matchAll(/"([a-z][a-zA-Z]*:[a-z][a-zA-Z]+)"/g)) if (m[1] !== "mailto:") called.add(m[1]);
    }
  const missing = [...called].filter((p) => !yaml.includes(`/api/run/${p.replace(":", "/")}`));
  if (missing.length) {
    console.error(`Not in ${spec}: ${missing.join(", ")}. Deploy the functions and run \`pnpm openapi\`.`);
    process.exit(1);
  }
  console.log(`OpenAPI spec covers the ${called.size} Convex paths the helper calls: ${[...called].join(", ")}`);
} else {
  const dir = mkdtempSync(join(tmpdir(), "echomail-openapi-"));
  try {
    // function-spec writes into the current folder, which must be the Convex project.
    const before = new Set(readdirSync(root));
    execFileSync("pnpm", ["exec", "convex", "function-spec", "--file"], { cwd: root, stdio: "inherit", env: process.env });
    const fnSpec = readdirSync(root).find((f) => f.startsWith("function_spec") && !before.has(f));
    if (!fnSpec) throw new Error("convex function-spec wrote nothing");
    copyFileSync(join(root, fnSpec), join(dir, fnSpec)); // dir may be on another filesystem
    rmSync(join(root, fnSpec));
    // It appends ".yaml" to the output name itself.
    execFileSync("pnpm", ["exec", "convex-helpers", "open-api-spec", "--input-file", join(dir, fnSpec), "--output-file", spec.replace(/\.yaml$/, "")], { cwd: root, stdio: "inherit" });
    console.log(`wrote ${spec}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
