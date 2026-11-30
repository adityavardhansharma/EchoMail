// The session token is the only secret on this machine. It is encrypted with the OS keychain (safeStorage).
import { app, safeStorage } from "electron";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = () => join(app.getPath("userData"), "session.bin");

export function getSession(): string | null {
  try {
    if (!existsSync(file()) || !safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(readFileSync(file()));
  } catch {
    return null;
  }
}

/** Refuses to store the token in plain text when no keychain is available. */
export function setSession(token: string): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  writeFileSync(file(), safeStorage.encryptString(token), { mode: 0o600 });
  return true;
}

export function clearSession(): void {
  rmSync(file(), { force: true });
}
