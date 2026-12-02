import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, keyringFromEnv, newRecoveryCode, normalizeRecoveryCode, randomToken, sha256Hex, verifySvix, type Keyring } from "./crypto";

const k1 = randomBytes(32).toString("base64");
const k2 = randomBytes(32).toString("base64");
const ringV1: Keyring = { current: 1, keys: { "1": k1 } };
const ringV2: Keyring = { current: 2, keys: { "1": k1, "2": k2 } };

describe("encryption with key versions", () => {
  it("round-trips and tags the key version", async () => {
    const box = await encrypt("re_secret_key", ringV1);
    expect(box.v).toBe(1);
    expect(box.ct).not.toContain("re_secret");
    expect(await decrypt(box, ringV1)).toBe("re_secret_key");
  });

  it("uses a fresh IV every time", async () => {
    const a = await encrypt("same", ringV1);
    const b = await encrypt("same", ringV1);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it("still decrypts old values after rotating to a new key", async () => {
    const old = await encrypt("written before rotation", ringV1);
    const fresh = await encrypt("written after rotation", ringV2);
    expect(fresh.v).toBe(2);
    expect(await decrypt(old, ringV2)).toBe("written before rotation");
    expect(await decrypt(fresh, ringV2)).toBe("written after rotation");
  });

  it("rejects tampered ciphertext and unknown key versions", async () => {
    const box = await encrypt("hello", ringV1);
    const bytes = Buffer.from(box.ct, "base64");
    bytes[0] ^= 1;
    await expect(decrypt({ ...box, ct: bytes.toString("base64") }, ringV1)).rejects.toThrow();
    await expect(decrypt({ ...box, v: 9 }, ringV1)).rejects.toThrow(/version 9/);
  });

  it("reads the keyring from env and validates it", () => {
    expect(keyringFromEnv({ ENCRYPTION_KEYS: JSON.stringify({ "1": k1 }), ENCRYPTION_KEY_CURRENT: "1" }).current).toBe(1);
    expect(() => keyringFromEnv({})).toThrow(/ENCRYPTION_KEYS/);
    expect(() => keyringFromEnv({ ENCRYPTION_KEYS: JSON.stringify({ "1": k1 }), ENCRYPTION_KEY_CURRENT: "2" })).toThrow(/no key/);
  });
});

describe("svix webhook signatures", () => {
  const secretBytes = randomBytes(24);
  const secret = `whsec_${secretBytes.toString("base64")}`;
  const body = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
  const id = "msg_123";
  const now = 1_800_000_000;
  const sign = (ts: number, b = body) => `v1,${createHmac("sha256", secretBytes).update(`${id}.${ts}.${b}`).digest("base64")}`;

  it("accepts a correct signature among several", async () => {
    expect(await verifySvix({ secret, id, timestamp: String(now), signature: `v1,bogus ${sign(now)}`, body, nowSeconds: now })).toBe(true);
  });
  it("rejects a changed body, wrong secret, missing headers and stale timestamps", async () => {
    expect(await verifySvix({ secret, id, timestamp: String(now), signature: sign(now), body: body + " ", nowSeconds: now })).toBe(false);
    expect(await verifySvix({ secret: `whsec_${randomBytes(24).toString("base64")}`, id, timestamp: String(now), signature: sign(now), body, nowSeconds: now })).toBe(false);
    expect(await verifySvix({ secret, id: null, timestamp: String(now), signature: sign(now), body, nowSeconds: now })).toBe(false);
    expect(await verifySvix({ secret, id, timestamp: String(now - 600), signature: sign(now - 600), body, nowSeconds: now })).toBe(false);
  });
});

describe("tokens and recovery codes", () => {
  it("makes long URL-safe tokens", () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
  });
  it("hashes with sha256", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("formats recovery codes without look-alike characters and normalizes input", () => {
    for (let i = 0; i < 50; i++) expect(newRecoveryCode()).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizeRecoveryCode(" k7qp 2m9x ")).toBe("K7QP-2M9X");
  });

  it("derives v2 link tokens and expires confirm tokens after 7 days", async () => {
    const { signLink, verifyLink } = await import("./crypto");
    const ring = { current: 1, keys: { "1": Buffer.alloc(32, 7).toString("base64") } };
    const day0 = Date.UTC(2026, 0, 1);
    const confirmTok = await signLink("confirm", "contact123", ring, day0);
    expect(await verifyLink("confirm", confirmTok, ring, day0 + 3 * 86_400_000)).toBe("contact123");
    expect(await verifyLink("confirm", confirmTok, ring, day0 + 8 * 86_400_000)).toBeNull();
    expect(await verifyLink("unsub", confirmTok, ring, day0)).toBeNull();

    const unsubTok = await signLink("unsub", "contact123", ring, day0);
    expect(await verifyLink("unsub", unsubTok, ring, day0 + 365 * 86_400_000)).toBe("contact123");
  });
});
