import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authorizeUrl, connectResend, pkcePair } from "./oauth";

describe("PKCE", () => {
  it("makes an S256 challenge from a verifier in the allowed character set", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    const expected = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
  });
});

describe("authorize URL", () => {
  it("carries every required parameter", () => {
    const u = new URL(authorizeUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:5000/oauth/callback", challenge: "ch", state: "st" }));
    expect(u.origin + u.pathname).toBe("https://api.resend.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "cid",
      response_type: "code",
      redirect_uri: "http://127.0.0.1:5000/oauth/callback",
      scope: "full_access",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });
});

describe("loopback flow", () => {
  it("returns the code when the browser comes back with matching state", async () => {
    let opened = "";
    const result = connectResend("cid", async (url) => {
      opened = url;
      const u = new URL(url);
      const redirect = u.searchParams.get("redirect_uri")!;
      // Simulate Resend redirecting the browser back to us.
      await fetch(`${redirect}?code=the-code&state=${u.searchParams.get("state")}`);
    });
    const r = await result;
    expect(opened).toContain("code_challenge_method=S256");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.code).toBe("the-code");
      expect(r.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
      expect(createHash("sha256").update(r.codeVerifier).digest("base64url")).toBe(new URL(opened).searchParams.get("code_challenge"));
    }
  });

  it("rejects a callback with the wrong state", async () => {
    const r = await connectResend("cid", async (url) => {
      const redirect = new URL(url).searchParams.get("redirect_uri")!;
      await fetch(`${redirect}?code=x&state=forged`);
    });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/didn't match/) });
  });

  it("reports a declined consent", async () => {
    const r = await connectResend("cid", async (url) => {
      const u = new URL(url);
      await fetch(`${u.searchParams.get("redirect_uri")}?error=access_denied&state=${u.searchParams.get("state")}`);
    });
    expect(r).toEqual({ ok: false, error: "You declined access in Resend." });
  });

  it("says so when no client id is configured", async () => {
    const r = await connectResend(undefined, async () => {});
    expect(r.ok).toBe(false);
  });
});
