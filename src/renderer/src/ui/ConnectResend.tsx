import { useState } from "react";
import { Button, ErrorNote, Field } from "./kit";

export type Grant =
  | { kind: "oauth"; code: string; codeVerifier: string; redirectUri: string }
  | { kind: "apiKey"; apiKey: string };

/**
 * Connect a Resend account: the browser sign-in (preferred) or a pasted full-access API key.
 * `onGrant` sends the grant to Convex and returns an error sentence, or null on success.
 */
export function ConnectResend({ onGrant, cta = "Connect with Resend" }: { onGrant: (g: Grant) => Promise<string | null>; cta?: string }) {
  const [mode, setMode] = useState<"oauth" | "key">("oauth");
  const [busy, setBusy] = useState<"browser" | "checking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");

  async function viaBrowser() {
    setError(null);
    setBusy("browser");
    const r = await window.echo.resend.connect();
    if (!r.ok) {
      setBusy(null);
      setError(r.error);
      return;
    }
    setBusy("checking");
    const err = await onGrant({ kind: "oauth", code: r.code, codeVerifier: r.codeVerifier, redirectUri: r.redirectUri });
    setBusy(null);
    if (err) setError(err);
  }

  async function viaKey(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("checking");
    const err = await onGrant({ kind: "apiKey", apiKey });
    setBusy(null);
    if (err) setError(err);
  }

  return (
    <div className="flex flex-col gap-4">
      {mode === "oauth" ? (
        <>
          <Button variant="primary" size="lg" block keys={["↵"]} busy={busy !== null} onClick={viaBrowser} autoFocus>
            {busy === "browser" ? "Waiting for Resend in your browser…" : busy === "checking" ? "Checking your account…" : cta}
          </Button>
          <p className="text-[12.5px] leading-[18px] text-ink-soft">
            Your browser opens Resend. Approve access and come back here. EchoMail never sees your Resend password.
          </p>
          <Button variant="ghost" onClick={() => setMode("key")} disabled={busy !== null}>
            Use an API key instead
          </Button>
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={viaKey}>
          <Field
            label="Resend API key"
            mono
            autoFocus
            placeholder="re_…"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            hint={
              <>
                Needs <b className="font-semibold text-ink-soft">full access</b>. Create one at{" "}
                <button type="button" className="underline underline-offset-2" onClick={() => window.echo.openExternal("https://resend.com/api-keys")}>
                  resend.com/api-keys
                </button>
                .
              </>
            }
          />
          <Button type="submit" variant="primary" size="lg" block keys={["↵"]} busy={busy !== null} disabled={!apiKey.trim()}>
            {busy ? "Checking your key…" : "Continue"}
          </Button>
          <Button variant="ghost" onClick={() => setMode("oauth")} disabled={busy !== null}>
            Connect with your browser instead
          </Button>
        </form>
      )}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
