// Resend OAuth 2.1 (public client + PKCE) for a desktop app.
// The system browser shows Resend's consent screen; the redirect lands on a one-shot server on 127.0.0.1.
// The code is handed to Convex, which exchanges it — tokens never live on this machine.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { OAuthResult } from "../shared/ipc";

export const AUTHORIZE_URL = "https://api.resend.com/oauth/authorize";
export const CALLBACK_PATH = "/oauth/callback";
const TIMEOUT_MS = 5 * 60_000;

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48)); // 64 chars, within 43–128
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function authorizeUrl(o: { clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const u = new URL(AUTHORIZE_URL);
  u.search = new URLSearchParams({
    client_id: o.clientId,
    response_type: "code",
    redirect_uri: o.redirectUri,
    scope: "full_access",
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b0b0c;color:#ededef;font:15px system-ui"><div style="text-align:center"><div style="font-size:20px;font-weight:600;margin-bottom:6px">${title}</div><div style="color:#a0a0a8">${text}</div></div>`;

let inFlight: Server | null = null;

export async function connectResend(clientId: string | undefined, openInBrowser: (url: string) => Promise<void>): Promise<OAuthResult> {
  if (!clientId) return { ok: false, error: "Connecting with Resend isn't set up in this build. Paste an API key instead." };
  inFlight?.close();

  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(24));

  return new Promise<OAuthResult>((resolve) => {
    let settled = false;
    const server = createServer();
    inFlight = server;
    const finish = (r: OAuthResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setTimeout(() => server.close(), 200);
      if (inFlight === server) inFlight = null;
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "Resend sign-in timed out. Try again." }), TIMEOUT_MS);

    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      const error = url.searchParams.get("error");
      if (url.searchParams.get("state") !== state) {
        res.end(page("That didn't work", "This sign-in link is stale. Go back to EchoMail and try again."));
        return finish({ ok: false, error: "Resend sign-in didn't match this request. Try again." });
      }
      if (error) {
        res.end(page("Not connected", "You can close this tab and return to EchoMail."));
        return finish({ ok: false, error: error === "access_denied" ? "You declined access in Resend." : `Resend said: ${url.searchParams.get("error_description") ?? error}` });
      }
      const code = url.searchParams.get("code");
      if (!code) {
        res.end(page("That didn't work", "No code came back from Resend."));
        return finish({ ok: false, error: "No code came back from Resend. Try again." });
      }
      res.end(page("Connected", "You can close this tab and return to EchoMail."));
      const { port } = server.address() as AddressInfo;
      finish({ ok: true, code, codeVerifier: verifier, redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}` });
    });

    // Port 0 = random free port. Resend allows any port for loopback redirects registered as http://127.0.0.1/oauth/callback.
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      openInBrowser(authorizeUrl({ clientId, redirectUri, challenge, state })).catch(() =>
        finish({ ok: false, error: "Couldn't open your browser for Resend sign-in." }),
      );
    });
    server.on("error", () => finish({ ok: false, error: "Couldn't start the sign-in listener on this computer." }));
  });
}
