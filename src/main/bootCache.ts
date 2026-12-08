// Fast, tiny encrypted boot snapshot (newest threads + shell metadata) kept directly by the main process.
//
// Pre-warmed in parallel with createWindow() (alongside getSession()), so warm boot paints inbox rows without
// waiting on Go helper spawn, D-Bus cache-key decryption, or Convex WebSocket handshake. Stored gzipped +
// safeStorage-encrypted (typically 30-150 KB, strictly capped at 4 MiB uncompressed).
import { app, safeStorage } from "electron";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";
import { currentDeployment } from "./sessionStore";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const MAX_BOOT_BYTES = 4 * 1024 * 1024;
const path = () => join(app.getPath("userData"), `boot-${currentDeployment()}.bin`);

let warmPromise: Promise<string | null> | null = null;
let cached: string | null | undefined = undefined;
let writing = false;
let queued: string | null = null;

async function readFromDisk(): Promise<string | null> {
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable().catch(() => safeStorage.isEncryptionAvailable()))) return null;
    const raw = await readFile(path()).catch(() => null);
    if (!raw) return null;
    const b64 = (await safeStorage.decryptStringAsync(raw).catch(() => ({ result: safeStorage.decryptString(raw) }))).result;
    const gz = Buffer.from(b64, "base64");
    const out = await gunzipAsync(gz);
    if (out.length > MAX_BOOT_BYTES) return null;
    return out.toString("utf8");
  } catch {
    return null;
  }
}

/** Kick off reading the boot snapshot early during app startup so it's ready in memory when the renderer asks. */
export function prewarmBootCache(): void {
  if (cached !== undefined || warmPromise) return;
  warmPromise = readFromDisk().then((val) => {
    cached = val;
    warmPromise = null;
    return val;
  });
}

export async function readBootCache(): Promise<string | null> {
  if (cached !== undefined) return cached;
  if (warmPromise) return warmPromise;
  prewarmBootCache();
  return warmPromise!;
}

async function flushWrite(json: string): Promise<boolean> {
  if (Buffer.byteLength(json, "utf8") > MAX_BOOT_BYTES) return false;
  try {
    const avail = await safeStorage.isAsyncEncryptionAvailable().catch(() => safeStorage.isEncryptionAvailable());
    if (!avail) return false;
    const gz = await gzipAsync(Buffer.from(json, "utf8"), { level: 6 });
    const sealed = await safeStorage.encryptStringAsync(gz.toString("base64")).catch(() => safeStorage.encryptString(gz.toString("base64")));
    const dst = path();
    const tmp = `${dst}.tmp`;
    await writeFile(tmp, sealed, { mode: 0o600 });
    await rename(tmp, dst);
    return true;
  } catch {
    return false;
  }
}

/** Coalesced async write: never blocks the main event loop or piles up concurrent writes. */
export async function writeBootCache(json: string): Promise<boolean> {
  if (Buffer.byteLength(json, "utf8") > MAX_BOOT_BYTES) return false;
  cached = json;
  if (writing) {
    queued = json;
    return true;
  }
  writing = true;
  let ok = false;
  try {
    let cur: string | null = json;
    while (cur !== null) {
      queued = null;
      ok = await flushWrite(cur);
      cur = queued;
    }
  } finally {
    writing = false;
  }
  return ok;
}

export async function clearBootCache(): Promise<void> {
  cached = null;
  queued = null;
  warmPromise = null;
  await rm(path(), { force: true }).catch(() => undefined);
  await rm(`${path()}.tmp`, { force: true }).catch(() => undefined);
}
