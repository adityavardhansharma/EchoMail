import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useSession } from "../lib/session";
import { ConnectResend, type Grant } from "../ui/ConnectResend";
import { Button, ErrorNote, Field } from "../ui/kit";
import { AuthFrame } from "./AuthFrame";
import { SecondFactor } from "./SecondFactor";
import { serverProblem } from "../lib/serverError";

export function ResetPassword({ back }: { back: () => void }) {
  const withResend = useAction(api.account.resetWithResend);
  const withCode = useAction(api.account.resetWithRecoveryCode);
  const { begin } = useSession();
  const [how, setHow] = useState<"resend" | "code">("resend");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);

  const ready = username.trim().length > 0 && password.length > 0;

  async function onGrant(grant: Grant) {
    let r: Awaited<ReturnType<typeof withResend>>;
    try {
      r = await withResend({ username, grant, newPassword: password, device: window.echo.device });
    } catch (err) {
      return serverProblem(err);
    }
    if (!r.ok && "needsCode" in r) {
      setTicket(r.ticket);
      return null;
    }
    if (!r.ok) return r.error;
    await begin(r.sessionToken);
    return null;
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let r: Awaited<ReturnType<typeof withCode>>;
    try {
      r = await withCode({ username, code, newPassword: password, device: window.echo.device });
    } catch (err) {
      setError(serverProblem(err));
      return;
    } finally {
      setBusy(false);
    }
    if (r.ok) await begin(r.sessionToken);
    else setError(r.error);
  }

  if (ticket)
    return (
      <AuthFrame mode="Reset password" say="Your new password is set once the code checks out." hints={[[["↵"], "continue"]]}>
        <SecondFactor ticket={ticket} onCancel={() => setTicket(null)} />
      </AuthFrame>
    );

  return (
    <AuthFrame mode="Reset password" say="Every other device is signed out after a reset." hints={[[["Esc"], "back to sign in"]]}>
      <div>
        <h2 className="m-0 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">Set a new password</h2>
        <p className="mt-2 text-[13px] leading-[20px] text-ink-soft">Prove it's you with the Resend account linked to EchoMail, or one of your recovery codes.</p>
      </div>
      <div className="seg self-start" role="tablist">
        <button role="tab" aria-selected={how === "resend"} onClick={() => setHow("resend")}>
          Verify with Resend
        </button>
        <button role="tab" aria-selected={how === "code"} onClick={() => setHow("code")}>
          Recovery code
        </button>
      </div>
      <Field label="Username" mono autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
      <Field label="New password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 10 characters." />
      {how === "resend" ? (
        ready ? (
          <ConnectResend onGrant={onGrant} cta="Verify with Resend" />
        ) : (
          <div className="note">Enter your username and a new password, then verify with Resend.</div>
        )
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submitCode}>
          <Field label="Recovery code" mono placeholder="XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} />
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" variant="primary" size="lg" block keys={["↵"]} busy={busy} disabled={!ready || !code}>
            Reset password
          </Button>
        </form>
      )}
      <Button variant="ghost" onClick={back}>
        Back to sign in
      </Button>
    </AuthFrame>
  );
}
