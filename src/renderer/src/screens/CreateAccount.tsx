import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { ConnectResend, type Grant } from "../ui/ConnectResend";
import { Button, ErrorNote, Field } from "../ui/kit";
import { AuthFrame, Steps } from "./AuthFrame";
import { serverProblem } from "../lib/serverError";

const STEPS = ["Connect Resend", "Username", "Recovery codes"];

/** Steps 1–2. Step 3 (recovery codes) is shown by App right after the session starts. */
export function CreateAccount({ back, created }: { back: () => void; created: (sessionToken: string, codes: string[]) => void }) {
  const connect = useAction(api.account.connectResend);
  const create = useAction(api.account.createAccount);
  const [claim, setClaim] = useState<{ token: string; kind: "oauth" | "apiKey" } | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onGrant(grant: Grant) {
    let r: Awaited<ReturnType<typeof connect>>;
    try {
      r = await connect({ grant });
    } catch (err) {
      return serverProblem(err);
    }
    if (!r.ok) return r.error;
    setClaim({ token: r.claimToken, kind: r.kind });
    return null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!claim) return;
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    setError(null);
    let r: Awaited<ReturnType<typeof create>>;
    try {
      r = await create({ claimToken: claim.token, username, password, device: window.echo.device });
    } catch (err) {
      setError(serverProblem(err));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      setError(r.error);
      if (r.error.startsWith("Your Resend connection timed out")) setClaim(null);
      return;
    }
    created(r.sessionToken, r.recoveryCodes);
  }

  return (
    <AuthFrame
      mode="New account"
      say={claim ? `Resend connected${claim.kind === "apiKey" ? " with an API key" : ""}` : "Step 1 of 3"}
      hints={[[["Esc"], "back to sign in"]]}
    >
      <Steps steps={STEPS} current={claim ? 1 : 0} />
      {!claim ? (
        <>
          <div>
            <h2 className="m-0 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">Connect your Resend account</h2>
            <p className="mt-2 text-[13px] leading-[20px] text-ink-soft">EchoMail sends and receives through your own Resend account. You link it once.</p>
          </div>
          <ConnectResend onGrant={onGrant} />
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div>
            <h2 className="m-0 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">Choose how you sign in</h2>
            <p className="mt-2 text-[13px] leading-[20px] text-ink-soft">You'll use these on every computer. Resend isn't needed to sign in.</p>
          </div>
          <Field label="Username" mono autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} hint="Letters, numbers, dots, dashes or underscores." />
          <Field label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 10 characters." />
          <Field label="Password again" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" variant="primary" size="lg" block keys={["↵"]} busy={busy} disabled={!username || !password || !confirm}>
            Create account
          </Button>
        </form>
      )}
      <Button variant="ghost" onClick={back}>
        Back to sign in
      </Button>
    </AuthFrame>
  );
}
