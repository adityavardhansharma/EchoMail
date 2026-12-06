// Attachments leaving the app: Save As, and dragging a file out of a message.
// Only short-lived signed links from our own storage are fetched.
import { app, dialog, nativeImage, session, type BrowserWindow, type WebContents } from "electron";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { helperJson } from "./helper";
import { sessionToken } from "./sessionStore";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { readCapped } from "../../convex/lib/safeFetch";

const MAX_BYTES = 60 * 1024 * 1024;
const HOSTS = new Set(
  ((import.meta.env.MAIN_VITE_STORAGE_HOSTS as string | undefined) ?? "")
    .split(",")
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
  const res = await session.fromPartition("echomail-files").fetch(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  } as RequestInit);
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  return Buffer.from(await readCapped(res, MAX_BYTES));
}

export async function saveAs(win: BrowserWindow | null, url: string, filename: string): Promise<{ ok: boolean; error?: string; path?: string }> {
  const name = safeFilename(filename);
  const opts = { defaultPath: join(app.getPath("downloads"), name) };
  const pick = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (pick.canceled || !pick.filePath) return { ok: false };
  try {
    writeFileSync(pick.filePath, await fetchBytes(url));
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
      rmSync(dirname(p.path), { recursive: true, force: true });
      prepared.delete(t);
    }
  }
  while (usedDragDirs.length && now - usedDragDirs[0].at > maxAgeMs) {
    const old = usedDragDirs.shift()!;
    rmSync(old.dir, { recursive: true, force: true });
  }
}

export function initDragCleanup(): void {
  // Off the startup path: last run's leftovers go in the background.
  void rm(DRAG_ROOT(), { recursive: true, force: true }).catch(() => undefined);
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
    rmSync(dirname(entry.path), { recursive: true, force: true });
    prepared.delete(oldest);
  }
  const dir = join(DRAG_ROOT(), randomBytes(8).toString("hex"));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, safeFilename(filename));
  writeFileSync(path, await fetchBytes(url));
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
