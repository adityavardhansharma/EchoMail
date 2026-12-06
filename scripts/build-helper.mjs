#!/usr/bin/env node
// Builds the native helper (helper/, Go) as static binaries.
//   node scripts/build-helper.mjs              this machine → helper/bin/echomail-helper (used by `pnpm dev`)
//   node scripts/build-helper.mjs --dist mac   release builds → helper/bin/<os>-<arch>/ (electron-builder picks them up)
// The Convex URL is baked in as the MCP server's default, the same way the app bakes it (see electron.vite.config.ts).
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const helper = join(root, "helper");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function convexUrl() {
  const fromEnv = process.env.ECHOMAIL_CONVEX_URL || process.env.RENDERER_VITE_CONVEX_URL || process.env.VITE_CONVEX_URL;
  if (fromEnv) return fromEnv;
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    const m = readFileSync(p, "utf8").match(/^(?:RENDERER_VITE_CONVEX_URL|VITE_CONVEX_URL|CONVEX_URL)=(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

const GO = { mac: "darwin", linux: "linux", win: "windows" };
const ARCH = { x64: "amd64", arm64: "arm64" };
const TARGETS = { mac: ["x64", "arm64"], linux: ["x64"], win: ["x64"] };

function build(goos, goarch, out) {
  const ldflags = `-s -w -X main.version=${pkg.version} -X main.defaultConvexURL=${convexUrl()}`;
  mkdirSync(join(out, ".."), { recursive: true });
  execFileSync("go", ["build", "-trimpath", "-ldflags", ldflags, "-o", out, "./cmd/echomail-helper"], {
    cwd: helper,
    stdio: "inherit",
    env: { ...process.env, CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch },
  });
  console.log(`built ${out}`);
}

const i = process.argv.indexOf("--dist");
if (i < 0) {
  const exe = process.platform === "win32" ? "echomail-helper.exe" : "echomail-helper";
  build(GO[{ darwin: "mac", linux: "linux", win32: "win" }[process.platform]], ARCH[process.arch] ?? process.arch, join(helper, "bin", exe));
} else {
  const os = process.argv[i + 1];
  if (!TARGETS[os]) throw new Error(`--dist mac|linux|win, got ${os}`);
  for (const arch of TARGETS[os]) {
    const exe = os === "win" ? "echomail-helper.exe" : "echomail-helper";
    build(GO[os], ARCH[arch], join(helper, "bin", `${os}-${arch}`, exe));
  }
}
