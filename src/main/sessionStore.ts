// The session token is the only secret on this machine. It is encrypted with the OS keychain (safeStorage).
import { app, safeStorage } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

declare const __ECHOMAIL_CONVEX_URL__: string;

/** A file-name-safe tag for the Convex deployment this build talks to, e.g. `silent-echidna-641.convex.cloud`. */
export function deploymentTag(url: string): string {
  try {
    return new URL(url).host.replace(/[^A-Za-z0-9.-]/g, "_") || "default";
  } catch {
    return "default";
  }
}

export const currentDeployment = () => deploymentTag(typeof __ECHOMAIL_CONVEX_URL__ === "string" ? __ECHOMAIL_CONVEX_URL__ : "");
// Tokens are per deployment: a dev or test build sharing this userData folder must never see (and, when its
// server rejects it, delete) the token the release app signed in with.
const file = () => join(app.getPath("userData"), `session-${currentDeployment()}.bin`);
/** Where builds up to 0.3.0 kept the token, whatever their deployment. */
const legacyFile = () => join(app.getPath("userData"), "session.bin");
const deviceFile = () => join(app.getPath("userData"), "device.bin");

/** The token in memory once read: the keychain round trip (libsecret over D-Bus on Linux) happens once. */
let cached: string | null | undefined;
let cachedFor = "";

export function getSession(): string | null {
  if (cachedFor !== file()) cached = undefined; // another profile / deployment folder
  if (cached !== undefined) return cached;
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const f = existsSync(file()) ? file() : existsSync(legacyFile()) ? legacyFile() : null;
    cached = f ? safeStorage.decryptString(readFileSync(f)) : null;
    cachedFor = file();
    return cached;
  } catch {
    return null;
  }
}

/** For main-process calls that act as the signed-in user (the helper's blob cache). */
export const sessionToken = (): string | null => getSession();

/** Refuses to store the token in plain text when no keychain is available. */
export function setSession(token: string): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  writeFileSync(file(), safeStorage.encryptString(token), { mode: 0o600 });
  rmSync(legacyFile(), { force: true });
  cached = token;
  cachedFor = file();
  return true;
}

/**
 * Forgets this deployment's token. The legacy file is left alone: it may belong to another deployment, and it is
 * only ever replaced by a successful sign-in (setSession).
 */
export function clearSession(): void {
  cached = undefined; // read again: a legacy token may still be there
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
