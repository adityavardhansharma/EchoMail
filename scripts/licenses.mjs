// Third-party licenses for what EchoMail ships.
//
// The app ships no node_modules: every JavaScript dependency is bundled in, which drops the LICENSE files the
// packages carried. So the build records which packages actually end up in each bundle (licensesPlugin, used by
// electron.vite.config.ts), and `node scripts/licenses.mjs` merges those with the native helper's Go modules into
// out/THIRD_PARTY_LICENSES.txt, which electron-builder ships next to the app (resources/THIRD_PARTY_LICENSES.txt).
// Electron and Chromium bring their own notices (LICENSE, LICENSES.chromium.html in the install folder).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const recordDir = join(root, "out", "licenses");

/** The directory of the package that owns `file` (the nearest package.json with a name, inside node_modules). */
function packageDir(file) {
  let dir = dirname(file);
  while (dir.includes("node_modules")) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        if (JSON.parse(readFileSync(pj, "utf8")).name) return dir;
      } catch {
        /* keep looking */
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** Vite/Rollup plugin: writes out/licenses/<name>.json listing the npm packages bundled into this build. */
export function licensesPlugin(name) {
  const dirs = new Set();
  return {
    name: "echomail-licenses",
    apply: "build",
    generateBundle(_opts, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of Object.keys(chunk.modules)) {
          const file = id.replace(/^\0/, "").split("?")[0];
          if (!file.includes("node_modules")) continue;
          const dir = packageDir(file);
          if (dir) dirs.add(dir);
        }
      }
      // CSS-only packages (fonts) leave no JS module behind; they're found through the CSS assets' sources.
      for (const id of this.getModuleIds()) {
        const file = id.replace(/^\0/, "").split("?")[0];
        if (file.includes("node_modules") && /\.(css|woff2?)$/.test(file)) {
          const dir = packageDir(file);
          if (dir) dirs.add(dir);
        }
      }
    },
    writeBundle() {
      mkdirSync(recordDir, { recursive: true });
      writeFileSync(join(recordDir, `${name}.json`), JSON.stringify([...dirs].sort()));
    },
  };
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$|^licen[cs]e[-_.]/i;

function licenseTexts(dir) {
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort()
    .map((f) => readFileSync(join(dir, f), "utf8").trim());
}

function npmEntries() {
  if (!existsSync(recordDir)) throw new Error("No build records in out/licenses. Run the build first.");
  const dirs = new Set(readdirSync(recordDir).flatMap((f) => JSON.parse(readFileSync(join(recordDir, f), "utf8"))));
  const byName = new Map();
  for (const dir of dirs) {
    const pj = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pj.name === "echomail") continue;
    const key = `${pj.name}@${pj.version}`;
    if (byName.has(key)) continue;
    const license = typeof pj.license === "string" ? pj.license : pj.license?.type ?? (pj.licenses ?? []).map((l) => l.type).join(" OR ") ?? "";
    byName.set(key, { name: pj.name, version: pj.version, license: license || "see text", texts: licenseTexts(dir), source: pj.homepage ?? (typeof pj.repository === "string" ? pj.repository : pj.repository?.url) ?? "" });
  }
  return [...byName.values()];
}

/** The native helper's Go modules (needs Go; the helper is built with it anyway). */
function goEntries() {
  const helper = join(root, "helper");
  let out;
  try {
    out = execFileSync("go", ["list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}", "./..."], { cwd: helper, encoding: "utf8" });
  } catch {
    console.warn("licenses: Go not found; the helper's modules are listed without their texts.");
    return null;
  }
  const seen = new Map();
  for (const line of out.split("\n")) {
    const [path, version, dir] = line.split("\t");
    if (!path || seen.has(path)) continue;
    seen.set(path, { name: path, version, license: "", texts: dir && existsSync(dir) ? licenseTexts(dir) : [], source: `https://${path}` });
  }
  return [...seen.values()];
}

function render(title, entries) {
  return entries
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => [`${"-".repeat(78)}`, `${e.name} ${e.version}${e.license ? ` (${e.license})` : ""}`, e.source && `Source: ${e.source}`, "", e.texts.join("\n\n") || "(No license file in the package; see its license field and source.)"].filter((x) => x !== "").join("\n"))
    .join("\n\n")
    .replace(/^/, `${"=".repeat(78)}\n${title}\n${"=".repeat(78)}\n\n`);
}

export function writeLicenses() {
  const npm = npmEntries();
  const go = goEntries() ?? [];
  const head = [
    "EchoMail third-party software notices",
    "",
    "EchoMail includes the open-source software listed below, under the licenses that follow each entry.",
    "Electron and Chromium notices ship with the app as LICENSE and LICENSES.chromium.html.",
    "",
  ].join("\n");
  const text = [head, render("JavaScript packages bundled into the app", npm), go.length ? render("Go modules in the native helper (echomail-helper)", go) : ""].filter(Boolean).join("\n\n");
  const file = join(root, "out", "THIRD_PARTY_LICENSES.txt");
  writeFileSync(file, `${text}\n`);
  const missing = [...npm, ...go].filter((e) => !e.texts.length).map((e) => e.name);
  console.log(`licenses: ${npm.length} npm packages, ${go.length} Go modules -> ${file}${missing.length ? ` (no license file: ${missing.join(", ")})` : ""}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeLicenses();
