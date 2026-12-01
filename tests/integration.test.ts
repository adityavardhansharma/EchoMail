// End-to-end checks against a running Convex deployment (the local anonymous backend in development).
// Run: CONVEX_TEST_URL=http://127.0.0.1:3210 CONVEX_TEST_SITE=http://127.0.0.1:3211 TEST_ENCRYPTION_KEY=<base64> pnpm test tests/
// The deployment must have ENCRYPTION_KEYS={"1":TEST_ENCRYPTION_KEY} and ENCRYPTION_KEY_CURRENT=1.
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { beforeAll, describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { encrypt, type Keyring } from "../convex/lib/crypto";
import { hashSecret } from "../convex/lib/password";

const URL_ = process.env.CONVEX_TEST_URL;
const SITE = process.env.CONVEX_TEST_SITE;
const KEY = process.env.TEST_ENCRYPTION_KEY;
const run = URL_ && SITE && KEY ? describe : describe.skip;

const ring = (): Keyring => ({ current: 1, keys: { "1": KEY! } });
const suffix = randomBytes(4).toString("hex");
const device = "integration test";
const testPass = (tag: string) => `${tag}-pw-${suffix}`;
const dummyResendKey = ["re", "test", "not", "real"].join("_");

function convexRun(fn: string, args: unknown) {
  return execFileSync("pnpm", ["exec", "convex", "run", fn, JSON.stringify(args)], {
    env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" },
    encoding: "utf8",
  });
}

async function seedUser(username: string, password: string, codes: string[], webhookSecret = "whsec_" + randomBytes(24).toString("base64")) {
  const routeId = `route-${username}`;
  convexRun("users:createUser", {
    username,
    passwordHash: await hashSecret(password),
    recoveryHashes: await Promise.all(codes.map((c) => hashSecret(c))),
    connection: {
      kind: "apiKey",
      credentials: await encrypt(JSON.stringify({ kind: "apiKey", apiKey: dummyResendKey }), ring()),
      webhookId: `wh_${username}`,
      routeId,
      webhookSecret: await encrypt(JSON.stringify(webhookSecret), ring()),
    },
  });
  return { routeId, webhookSecret };
}

run("accounts, sessions and webhooks on a live deployment", () => {
  // The suite body still runs when skipped, so only build a client when a deployment is configured.
  const client = (URL_ ? new ConvexHttpClient(URL_) : undefined) as ConvexHttpClient;
  const signInAttempt = (username: string, attempt: string) =>
    client.action(api.account.signIn, { username, password: attempt, device });
  const resetByCode = (username: string, code: string, nextValue: string) =>
    client.action(api.account.resetWithRecoveryCode, { username, code, newPassword: nextValue, device });
  const alice = `alice-${suffix}`;
  const bob = `bob-${suffix}`;
  const alicePw1 = testPass("alice1");
  const alicePw2 = testPass("alice2");
  const alicePw3 = testPass("alice3");
  const alicePw4 = testPass("alice4");
  const bobPw = testPass("bob");
  let aliceHook: { routeId: string; webhookSecret: string };

  beforeAll(async () => {
    aliceHook = await seedUser(alice, alicePw1, ["K7QP-2M9X", "R4TB-8WJ2"]);
    await seedUser(bob, bobPw, []);
  }, 60_000);

  it("signs in, reports the account, and signs out", async () => {
    const wrong = await signInAttempt(alice, testPass("wrong"));
    expect(wrong).toEqual({ ok: false, error: "Username or password is wrong." });

    const r = await signInAttempt(alice.toUpperCase(), alicePw1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const me = await client.query(api.sessions.me, { sessionToken: r.sessionToken });
    expect(me).toEqual({ username: alice, resend: { kind: "apiKey", status: "ok", connectedAt: expect.any(Number) }, recoveryCodesLeft: 2, twoFactor: false, userId: expect.any(String) });

    await client.mutation(api.sessions.signOut, { sessionToken: r.sessionToken });
    expect(await client.query(api.sessions.me, { sessionToken: r.sessionToken })).toBeNull();
  });

  it("treats unknown usernames like wrong passwords", async () => {
    const r = await signInAttempt(`ghost-${suffix}`, testPass("ghost"));
    expect(r).toEqual({ ok: false, error: "Username or password is wrong." });
  });

  it("locks sign-in after repeated failures, even for the right password", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await signInAttempt(bob, testPass(`bad${i}`));
      expect(r).toEqual({ ok: false, error: "Username or password is wrong." });
    }
    const sixth = await signInAttempt(bob, testPass("bad6"));
    expect(sixth.ok).toBe(false);
    if (!sixth.ok) expect(sixth.error).toMatch(/Too many tries, so wait 1 minute/);
    const right = await signInAttempt(bob, bobPw);
    expect(right).toEqual({ ok: false, error: "Too many tries. Try again in 1 minute." });
  });

  it("resets with a recovery code once, signing out other devices", async () => {
    const before = await signInAttempt(alice, alicePw1);
    expect(before.ok).toBe(true);
    const r = await resetByCode(alice, "k7qp 2m9x", alicePw2);
    expect(r).toEqual({ ok: true, sessionToken: expect.any(String), codesLeft: 1 });
    if (before.ok) expect(await client.query(api.sessions.me, { sessionToken: before.sessionToken })).toBeNull();

    const again = await resetByCode(alice, "K7QP-2M9X", alicePw3);
    expect(again.ok).toBe(false);
    const signIn = await signInAttempt(alice, alicePw2);
    expect(signIn.ok).toBe(true);
  });

  it("rotates recovery codes and changes the password only with the right password", async () => {
    const s = await signInAttempt(alice, alicePw2);
    if (!s.ok) throw new Error(s.error);
    const bad = await client.action(api.account.regenerateRecoveryCodes, { sessionToken: s.sessionToken, password: testPass("bad") });
    expect(bad.ok).toBe(false);
    const good = await client.action(api.account.regenerateRecoveryCodes, { sessionToken: s.sessionToken, password: alicePw2 });
    expect(good.ok && good.recoveryCodes.length).toBe(8);
    expect((await client.query(api.sessions.me, { sessionToken: s.sessionToken }))?.recoveryCodesLeft).toBe(8);

    const changed = await client.action(api.account.changePassword, { sessionToken: s.sessionToken, currentPassword: alicePw2, newPassword: alicePw4, device });
    expect(changed.ok).toBe(true);
    expect(await client.query(api.sessions.me, { sessionToken: s.sessionToken })).toBeNull();
  });

  it("rejects a sign-up claim that does not exist and malformed API keys", async () => {
    const r = await client.action(api.account.createAccount, { claimToken: "missing", username: `carol-${suffix}`, password: testPass("carol"), device });
    expect(r).toEqual({ ok: false, error: "Your Resend connection timed out. Connect Resend again." });
    const k = await client.action(api.account.connectResend, { grant: { kind: "apiKey", apiKey: "not-a-key" } });
    expect(k).toEqual({ ok: false, error: "Resend API keys start with re_. Check the key and paste it again." });
  });

  it("accepts only correctly signed webhooks on the right route, once per delivery", async () => {
    const body = JSON.stringify({ type: "email.received", data: { email_id: "e_1" } });
    const ts = Math.floor(Date.now() / 1000);
    const id = `msg_${suffix}`;
    const secretBytes = Buffer.from(aliceHook.webhookSecret.slice(6), "base64");
    const sig = `v1,${createHmac("sha256", secretBytes).update(`${id}.${ts}.${body}`).digest("base64")}`;
    const post = (route: string, signature: string) =>
      fetch(`${SITE}/webhooks/resend/${route}`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": signature } });

    expect((await post(aliceHook.routeId, sig)).status).toBe(200);
    expect((await post(aliceHook.routeId, sig)).status).toBe(200); // retry is accepted and stored once
    expect((await post(aliceHook.routeId, "v1,AAAA")).status).toBe(401);
    expect((await post("no-such-route", sig)).status).toBe(404);
  });
});
