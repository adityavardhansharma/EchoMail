// Web Crypto only, so this file works in both Convex runtimes and in tests.

export type Encrypted = { v: number; iv: string; ct: string };

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export type Bytes = Uint8Array<ArrayBuffer>;

export function fromB64(b64: string): Bytes {
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export function toB64Url(bytes: Uint8Array): string {
  return toB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomBytes(n: number): Bytes {
  const b = new Uint8Array(new ArrayBuffer(n));
  crypto.getRandomValues(b);
  return b;
}

/** URL-safe random token, 256 bits by default. */
export function randomToken(bytes = 32): string {
  return toB64Url(randomBytes(bytes));
}

export async function sha256Hex(input: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(input)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type Keyring = { current: number; keys: Record<string, string> };

/** Reads ENCRYPTION_KEYS ({"1":"<base64 32 bytes>", ...}) and ENCRYPTION_KEY_CURRENT. */
export function keyringFromEnv(env: Record<string, string | undefined> = process.env): Keyring {
  const raw = env.ENCRYPTION_KEYS;
  const current = Number(env.ENCRYPTION_KEY_CURRENT ?? "1");
  if (!raw) throw new Error("ENCRYPTION_KEYS is not set on this deployment.");
  const keys = JSON.parse(raw) as Record<string, string>;
  if (!keys[String(current)]) throw new Error(`ENCRYPTION_KEY_CURRENT=${current} has no key in ENCRYPTION_KEYS.`);
  return { current, keys };
}

async function importKey(b64: string): Promise<CryptoKey> {
  const raw = fromB64(b64);
  if (raw.length !== 32) throw new Error("Encryption keys must be 32 bytes.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(plaintext: string, ring: Keyring = keyringFromEnv()): Promise<Encrypted> {
  const iv = randomBytes(12);
  const key = await importKey(ring.keys[String(ring.current)]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plaintext)));
  return { v: ring.current, iv: toB64(iv), ct: toB64(ct) };
}

export async function decrypt(box: Encrypted, ring: Keyring = keyringFromEnv()): Promise<string> {
  const b64 = ring.keys[String(box.v)];
  if (!b64) throw new Error(`No encryption key for version ${box.v}.`);
  const key = await importKey(b64);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(box.iv) }, key, fromB64(box.ct));
  return dec.decode(pt);
}

export async function encryptJson(value: unknown, ring?: Keyring): Promise<Encrypted> {
  return encrypt(JSON.stringify(value), ring);
}
export async function decryptJson<T>(box: Encrypted, ring?: Keyring): Promise<T> {
  return JSON.parse(await decrypt(box, ring)) as T;
}

/**
 * Verifies a Svix-signed webhook (the scheme Resend uses).
 * Signed content is `${id}.${timestamp}.${body}`, HMAC-SHA256 with the base64 part of `whsec_...`.
 * The signature header holds space-separated `v1,<base64>` entries; any match passes.
 */
export async function verifySvix(opts: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<boolean> {
  const { secret, id, timestamp, signature, body } = opts;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > (opts.toleranceSeconds ?? 300)) return false;
  const keyBytes = fromB64(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = toB64(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${timestamp}.${body}`))));
  return signature.split(" ").some((part) => {
    const [ver, sig] = part.split(",");
    return ver === "v1" && sig !== undefined && timingSafeEqual(sig, mac);
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Recovery codes like K7QP-2M9X, from an alphabet without look-alike characters. */
export function newRecoveryCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += alphabet[b[i] % alphabet.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export function normalizeRecoveryCode(input: string): string {
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

async function linkMacLegacy(keyB64: string, purpose: string, id: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", fromB64(keyB64), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`echomail-link:${purpose}:${id}`)));
  return toB64Url(mac.subarray(0, 18));
}

async function linkKey(masterB64: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", fromB64(masterB64) as Uint8Array<ArrayBuffer>, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("echomail"), info: enc.encode("link-mac-v2") },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

async function linkMacV2(keyB64: string, payload: string): Promise<string> {
  const key = await linkKey(keyB64);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return toB64Url(mac);
}

const DAY_MS = 86_400_000;
const CONFIRM_MAX_DAYS = 7;

/**
 * A link token for a public endpoint (list confirm / unsubscribe):
 * - confirm: `<id>.<day>.<v>.2.<mac>` (expires after 7 days)
 * - others (unsub): `<id>.<v>.2.<mac>` (no expiry)
 */
export async function signLink(purpose: string, id: string, ring: Keyring = keyringFromEnv(), now = Date.now()): Promise<string> {
  const key = ring.keys[String(ring.current)];
  if (purpose === "confirm") {
    const day = Math.floor(now / DAY_MS);
    const mac = await linkMacV2(key, `echomail-link:${purpose}:${id}:${day}`);
    return `${id}.${day}.${ring.current}.2.${mac}`;
  }
  const mac = await linkMacV2(key, `echomail-link:${purpose}:${id}`);
  return `${id}.${ring.current}.2.${mac}`;
}

/** The id inside a valid link token, or null. */
export async function verifyLink(purpose: string, token: string, ring: Keyring = keyringFromEnv(), now = Date.now()): Promise<string | null> {
  if (purpose === "confirm") {
    const m2 = token.match(/^([A-Za-z0-9_-]{1,64})\.(\d{1,8})\.(\d{1,4})\.2\.([A-Za-z0-9_-]{43})$/);
    if (m2) {
      const [, id, dayStr, ver, sig] = m2;
      const key = ring.keys[ver];
      if (!key) return null;
      const day = Number(dayStr);
      const today = Math.floor(now / DAY_MS);
      if (today - day > CONFIRM_MAX_DAYS || day > today + 1) return null;
      const expected = await linkMacV2(key, `echomail-link:${purpose}:${id}:${day}`);
      return timingSafeEqual(expected, sig) ? id : null;
    }
  }
  const m2 = token.match(/^([A-Za-z0-9_-]{1,64})\.(\d{1,4})\.2\.([A-Za-z0-9_-]{43})$/);
  if (m2 && purpose !== "confirm") {
    const [, id, ver, sig] = m2;
    const key = ring.keys[ver];
    if (!key) return null;
    const expected = await linkMacV2(key, `echomail-link:${purpose}:${id}`);
    return timingSafeEqual(expected, sig) ? id : null;
  }
  // Legacy v1 format transition support
  const m1 = token.match(/^([A-Za-z0-9_-]{1,64})\.(\d{1,4})\.([A-Za-z0-9_-]{24})$/);
  if (!m1) return null;
  const key = ring.keys[m1[2]];
  if (!key) return null;
  return timingSafeEqual(await linkMacLegacy(key, purpose, m1[1]), m1[3]) ? m1[1] : null;
}
