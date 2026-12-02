// The session token is the only secret on this machine. It is encrypted with the OS keychain (safeStorage).
import { app, safeStorage } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = () => join(app.getPath("userData"), "session.bin");
const deviceFile = () => join(app.getPath("userData"), "device.bin");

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

/** Stable per-machine device identifier encrypted in safeStorage, used to isolate sign-in rate-limit buckets. */
export function getDeviceId(): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    if (existsSync(deviceFile())) {
      return safeStorage.decryptString(readFileSync(deviceFile()));
    }
    const id = randomBytes(32).toString("hex");
    writeFileSync(deviceFile(), safeStorage.encryptString(id), { mode: 0o600 });
    return id;
  } catch {
    return null;
  }
}
