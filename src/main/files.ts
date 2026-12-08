// Attachments leaving the app: Save As, and dragging a file out of a message.
// Only short-lived signed links from our own storage are fetched.
import { app, dialog, nativeImage, type BrowserWindow, type WebContents } from "electron";
import { createWriteStream, rmSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { helperJson, isHelperRunning } from "./helper";
import { sessionToken } from "./sessionStore";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { readCapped } from "../../convex/lib/safeFetch";

const MAX_BYTES = 60 * 1024 * 1024;
const HOSTS = new Set(
  [
    ...((import.meta.env.MAIN_VITE_STORAGE_HOSTS as string | undefined) ?? "").split(","),
    (() => {
      try {
        const u = import.meta.env.MAIN_VITE_EDGE_BLOB_URL as string | undefined;
        return u ? new URL(u).hostname : "";
      } catch {
        return "";
      }
    })(),
  ]
    .map((s) => s.trim())
    .filter(Boolean),
);

/** Our storage hosts: pinned at build time via MAIN_VITE_STORAGE_HOSTS, plus local dev backend when unpackaged. */
export function isStorageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return HOSTS.has(u.hostname);
    return !app.isPackaged && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

/** Keeps a downloaded name inside its folder and free of control characters. */
export function safeFilename(name: string): string {
  const cleaned = basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f<>:"|?*]/g, "_").replace(/^\.+/, "").trim();
  return (cleaned || "attachment").slice(0, 200);
}

export async function fetchBytes(url: string): Promise<Buffer> {
  if (!isStorageUrl(url)) throw new Error("Not a storage link.");
  const res = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  return Buffer.from(await readCapped(res, MAX_BYTES));
}

/** Streams a storage URL straight to a file via atomic temp + rename (~64 KB RAM, zero sync main-thread writes). */
async function streamToFile(url: string, dest: string): Promise<void> {
  if (!isStorageUrl(url)) throw new Error("Not a storage link.");
  const res = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
  const len = Number(res.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(len) && len > MAX_BYTES) throw new Error("File exceeds maximum size.");
  const tmp = `${dest}.${randomBytes(4).toString("hex")}.part`;
  let seen = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > MAX_BYTES) cb(new Error("File exceeds maximum size."));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as import("node:stream/web").ReadableStream), cap, createWriteStream(tmp));
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

export async function saveAs(win: BrowserWindow | null, url: string, filename: string): Promise<{ ok: boolean; error?: string; path?: string }> {
  const name = safeFilename(filename);
  const opts = { defaultPath: join(app.getPath("downloads"), name) };
  const pick = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (pick.canceled || !pick.filePath) return { ok: false };
  try {
    await streamToFile(url, pick.filePath);
    return { ok: true, path: pick.filePath };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Download failed." };
  }
}

const prepared = new Map<string, { path: string; at: number }>();
const usedDragDirs: Array<{ dir: string; at: number }> = [];
const DRAG_ROOT = () => join(app.getPath("temp"), "echomail-drag");

function sweep(maxAgeMs = 10 * 60_000) {
  const now = Date.now();
  for (const [t, p] of prepared) {
    if (now - p.at > maxAgeMs) {
      void rm(dirname(p.path), { recursive: true, force: true }).catch(() => undefined);
      prepared.delete(t);
    }
  }
  while (usedDragDirs.length && now - usedDragDirs[0].at > maxAgeMs) {
    const old = usedDragDirs.shift()!;
    void rm(old.dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function initDragCleanup(): void {
  // Off the startup path: last run's leftovers go in the background (skip if helper already owns dragDir).
  if (!isHelperRunning()) void rm(DRAG_ROOT(), { recursive: true, force: true }).catch(() => undefined);
  app.on("will-quit", () => rmSync(DRAG_ROOT(), { recursive: true, force: true }));
}

/** Save As through the native helper: streamed from the local cache, downloaded once. null = helper unavailable. */
export async function saveAttachment(win: BrowserWindow | null, id: string, filename: string): Promise<{ ok: boolean; error?: string; path?: string } | null> {
  const name = safeFilename(filename);
  const opts = { defaultPath: join(app.getPath("downloads"), name) };
  const pick = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (pick.canceled || !pick.filePath) return { ok: false };
  const r = await helperJson<{ ok?: boolean; error?: string }>("POST", "/v1/save", { session: sessionToken(), json: { id, dest: pick.filePath } });
  if (!r) return null;
  return r.status === 200 && r.value?.ok ? { ok: true, path: pick.filePath } : { ok: false, error: r.value?.error ?? "Download failed." };
}

/** A drag-out file written by the helper. Returns a token for startDrag, or null. */
export async function prepareDragAttachment(id: string, filename: string): Promise<string | null> {
  sweep();
  const r = await helperJson<{ path?: string }>("POST", "/v1/drag", { session: sessionToken(), json: { id, filename: safeFilename(filename) } });
  if (!r || r.status !== 200 || !r.value?.path) return null;
  const token = randomBytes(12).toString("hex");
  prepared.set(token, { path: r.value.path, at: Date.now() });
  return token;
}

/** Downloads ahead of a drag (startDrag needs a real file at dragstart). Returns a single-use token. */
export async function prepareDrag(url: string, filename: string): Promise<string> {
  sweep();
  while (prepared.size >= 50) {
    const oldest = prepared.keys().next().value;
    if (!oldest) break;
    const entry = prepared.get(oldest)!;
    void rm(dirname(entry.path), { recursive: true, force: true }).catch(() => undefined);
    prepared.delete(oldest);
  }
  const dir = join(DRAG_ROOT(), randomBytes(8).toString("hex"));
  await mkdir(dir, { recursive: true });
  const path = join(dir, safeFilename(filename));
  await streamToFile(url, path);
  const token = randomBytes(12).toString("hex");
  prepared.set(token, { path, at: Date.now() });
  return token;
}

let dragIcon: Electron.NativeImage | null = null;
function icon() {
  if (dragIcon) return dragIcon;
  // A 16×16 grey square drawn in memory (BGRA).
  const px = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < 256; i++) px.writeUInt32LE(0xff9a9aa2, i * 4);
  dragIcon = nativeImage.createFromBitmap(px, { width: 16, height: 16 });
  return dragIcon;
}

export function startDrag(contents: WebContents, token: string): void {
  const entry = prepared.get(token);
  if (!entry) return;
  prepared.delete(token);
  usedDragDirs.push({ dir: dirname(entry.path), at: Date.now() });
  contents.startDrag({ file: entry.path, icon: icon() });
}
