// Local files: attaching from disk and saving attachments to disk.
// An agent can be steered by text inside an email, so paths are checked: no hidden files or folders (keys, tokens,
// configs), regular files only, symlinks resolved first, and, when ECHOMAIL_FILE_ROOTS is set, only inside those
// folders. Saving never overwrites anything.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const ATTACH_MAX_BYTES = 30 * 1024 * 1024;

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".ics": "text/calendar",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};

export const contentTypeOf = (path: string) => TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

export const isTextType = (type: string) => /^text\/|^application\/(json|xml|csv)|\+xml$|\+json$/i.test(type);

function expand(p: string): string {
  const s = p.trim();
  if (s === "~") return homedir();
  if (s.startsWith("~/")) return join(homedir(), s.slice(2));
  if (!isAbsolute(s)) throw new Error(`Use an absolute path (or ~/…): ${p}`);
  return resolve(s);
}

function roots(): string[] | null {
  const raw = process.env.ECHOMAIL_FILE_ROOTS;
  if (!raw?.trim()) return null;
  return raw
    .split(process.platform === "win32" ? ";" : ":")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      try {
        return realpathSync(expand(r));
      } catch {
        return expand(r);
      }
    });
}

function hiddenPart(path: string): string | null {
  return path.split(sep).find((part) => part.startsWith(".") && part !== "." && part !== "..") ?? null;
}

function checkAllowed(real: string, verb: string) {
  const hidden = hiddenPart(real);
  if (hidden) throw new Error(`Won't ${verb} inside hidden folders or hidden files (${hidden}). Move the file somewhere visible first.`);
  const allowed = roots();
  const inside = (root: string) => {
    const rel = relative(root, real);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  if (allowed && !allowed.some(inside)) {
    throw new Error(`${real} is outside the folders allowed by ECHOMAIL_FILE_ROOTS.`);
  }
}

/** Reads a file the agent wants to attach, after the checks above. */
export function readForAttach(p: string): { name: string; bytes: Buffer; contentType: string; path: string } {
  const abs = expand(p);
  if (!existsSync(abs)) throw new Error(`No file at ${abs}.`);
  const real = realpathSync(abs);
  checkAllowed(real, "attach files");
  const st = statSync(real);
  if (!st.isFile()) throw new Error(`${real} isn't a regular file.`);
  if (st.size === 0) throw new Error(`${real} is empty.`);
  if (st.size > ATTACH_MAX_BYTES) throw new Error(`${basename(real)} is over 30 MB, the limit per email.`);
  return { name: basename(real), bytes: readFileSync(real), contentType: contentTypeOf(real), path: real };
}

const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "_").slice(0, 200) || "file";

/** Saves bytes into `dir` under a name that doesn't exist yet. */
export function saveInto(dir: string, filename: string, bytes: Uint8Array): string {
  const absDir = expand(dir);
  mkdirSync(absDir, { recursive: true });
  const realDir = realpathSync(absDir);
  checkAllowed(realDir, "save files");
  const name = safeName(filename);
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = join(realDir, name);
  for (let i = 2; existsSync(target); i++) target = join(realDir, `${stem} (${i})${ext}`);
  writeFileSync(target, bytes, { flag: "wx" });
  return target;
}
