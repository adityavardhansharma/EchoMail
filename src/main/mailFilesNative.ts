// Import and export through the native helper (helper/internal/mailfiles): parsing .mbox/.eml and writing
// .mbox/.zip happen there, off Electron's main thread. The dialogs stay here. Each function returns undefined when
// the helper isn't available, and the caller falls back to the TypeScript version (src/main/mailFiles.ts).
import { app, dialog, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { ExportItemWire, ImportChunk, ImportSource } from "../shared/ipc";
import { helper, helperJson } from "./helper";
import { sessionToken } from "./sessionStore";

/** Handles the helper issued (imports and exports), so later calls for them go back to it. */
const native = new Set<string>();
export const isNative = (handle: string) => native.has(handle);

async function call<T>(path: string, json: unknown): Promise<T | undefined> {
  const r = await helperJson<T>("POST", path, { json, session: sessionToken() });
  if (!r) return undefined;
  // Errors come back as a 4xx/5xx, and some (file system ones) as a 200 with an `error` field.
  const err = (r.value as { error?: unknown } | null)?.error;
  if (r.status >= 400 || typeof err === "string") throw new Error(typeof err === "string" ? err : "The mail file couldn't be handled.");
  return r.value;
}

export async function pickImportNative(win: BrowserWindow | null): Promise<ImportSource | null | undefined> {
  if (!(await helper())) return undefined; // before the dialog, so the fallback doesn't ask twice
  const opts: Electron.OpenDialogOptions = {
    title: "Import mail",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "Mail archives", extensions: ["mbox", "mbx", "eml"] },
      { name: "All files", extensions: ["*"] },
    ],
  };
  const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (pick.canceled || !pick.filePaths.length) return null;
  const s = await call<ImportSource | null>("/v1/import/open", { paths: pick.filePaths });
  if (s) native.add(s.handle);
  return s;
}

export async function reopenImportNative(fingerprint: string): Promise<ImportSource | null | undefined> {
  const s = await call<ImportSource | null>("/v1/import/reopen", { fingerprint });
  if (s) native.add(s.handle);
  return s;
}

export const readImportNative = (handle: string, offset: number, max: number) => call<ImportChunk>("/v1/import/read", { handle, offset, max });

/**
 * Export stays on the TypeScript path for now: export pages carry short-lived signed URLs (exportActions.page) and
 * the helper's mail-file routes only open blobs by id. Returning undefined makes the caller use mailFiles.ts.
 */
const NATIVE_EXPORT = false;

export async function beginExportNative(win: BrowserWindow | null, format: "mbox" | "zip"): Promise<{ handle: string; path: string } | null | undefined> {
  if (!NATIVE_EXPORT || !(await helper())) return undefined;
  const name = `EchoMail export ${new Date().toISOString().slice(0, 10)}.${format}`;
  const opts = { defaultPath: join(app.getPath("downloads"), name), filters: [format === "mbox" ? { name: "Mailbox", extensions: ["mbox"] } : { name: "Zip of .eml files", extensions: ["zip"] }] };
  const pick = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (pick.canceled || !pick.filePath) return null;
  const r = await call<{ id: string }>("/v1/export/begin", { path: pick.filePath, format });
  if (!r) return undefined;
  native.add(r.id);
  return { handle: r.id, path: pick.filePath };
}

export const writeExportNative = (handle: string, items: ExportItemWire[]) => call<{ ok: boolean; written: number; error?: string }>("/v1/export/item", { id: handle, items });

export async function finishExportNative(handle: string, cancel: boolean): Promise<{ ok: boolean; path?: string } | undefined> {
  native.delete(handle);
  return call<{ ok: boolean; path?: string }>("/v1/export/finish", { id: handle, cancel });
}
