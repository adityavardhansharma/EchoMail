# EchoMail

A fast, keyboard-first desktop mail client (Electron) on Resend, Convex and Cloudflare R2. Product plan: [DISCUSSION.md](DISCUSSION.md). Design: [design/](design/).

## Status

**Phase 0 (foundations) is built:** desktop shell, accounts, sessions, Resend connection, recovery and the security baseline. Mail itself arrives in Phase 1.

## Setup

```bash
pnpm install
```

1. **Convex.** Start a deployment (asks you to log in or create a project the first time):

   ```bash
   pnpm convex:dev
   ```

   This writes `VITE_CONVEX_URL` to `.env.local`. Keep it running while developing.

2. **Encryption keys** for Resend credentials and webhook secrets:

   ```bash
   KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
   npx convex env set ENCRYPTION_KEYS "{\"1\":\"$KEY\"}"
   npx convex env set ENCRYPTION_KEY_CURRENT 1
   ```

   To rotate later, add `"2"` to `ENCRYPTION_KEYS` and set `ENCRYPTION_KEY_CURRENT=2`. Old values stay readable.

3. **Connect with Resend (OAuth)**, optional. Without it, people paste a full-access API key instead.

   ```bash
   pnpm register-oauth-client
   ```

   Then follow the two printed commands.

4. **Run the app:**

   ```bash
   pnpm dev
   ```

## Checks

```bash
pnpm typecheck
pnpm test
```

End-to-end tests run against a live deployment when `CONVEX_TEST_URL`, `CONVEX_TEST_SITE` and `TEST_ENCRYPTION_KEY` are set (see `tests/integration.test.ts`).

## How Phase 0 works

- **Sessions:** an opaque 256-bit token per device, kept encrypted by the OS keychain (`safeStorage`). Convex stores only its SHA-256. Sessions last 90 days and slide while in use. A password change or reset signs out every device.
- **Passwords and recovery codes:** scrypt (N=2^15, r=8, p=1). Eight single-use recovery codes are shown once at signup.
- **Lockout:** 5 free failures per username, then 1 minute doubling up to 1 hour. Unknown usernames take the same time and get the same message.
- **Resend credentials:** OAuth tokens or API keys are encrypted with AES-256-GCM, tagged with a key version. OAuth codes are exchanged on Convex, so tokens never touch the device. Refreshes are serialized because Resend revokes a grant if a rotated refresh token is reused.
- **Which Resend account is this?** Resend returns no account id, so EchoMail recognizes an account by the webhook it registered in it (`/webhooks/resend/<routeId>`). This drives the duplicate check at signup, "Verify with Resend" password resets, and reconnects.
- **Webhooks:** each account has its own route and signing secret. Signatures are verified (Svix scheme, 5-minute tolerance), events are stored once per delivery, and the response is immediate.
- **Revoked access:** a 401 or dead refresh token flips the connection to "reconnect", and the app shows Reconnect Resend. No mail is lost.
- **Electron:** frameless window with custom controls, `contextIsolation`, `sandbox` and no Node in the renderer. A narrow preload bridge, no in-app navigation, and external links go to the system browser. Production builds have a strict CSP.
