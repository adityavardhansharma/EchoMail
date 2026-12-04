// Recent mail kept on this computer for reading offline. Encrypted with the OS keychain (safeStorage), per deployment,
// and deleted on sign out. Without a keychain nothing is written: mail is never stored in plain text.
import { app, safeStorage } from "electron";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentDeployment } from "./sessionStore";

/** Upper bound for the encrypted snapshot. The app trims to well under this; it only guards against a runaway write. */
export const MAX_CACHE_BYTES = 40 * 1024 * 1024;

const file = () => join(app.getPath("userData"), `offline-${currentDeployment()}.bin`);

export function readOfflineCache(): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable() || !existsSync(file())) return null;
    return safeStorage.decryptString(readFileSync(file()));
  } catch {
    return null;
  }
}

export function writeOfflineCache(json: string): boolean {
  if (!safeStorage.isEncryptionAvailable() || json.length > MAX_CACHE_BYTES) return false;
  try {
    writeFileSync(file(), safeStorage.encryptString(json), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function clearOfflineCache(): void {
  rmSync(file(), { force: true });
}
