import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useSession } from "../lib/session";
import { Button, ErrorNote, Field } from "../ui/kit";
import { AuthFrame } from "./AuthFrame";
import { SecondFactor } from "./SecondFactor";
import { serverProblem } from "../lib/serverError";

export function SignIn({ go }: { go: (v: "create" | "reset") => void }) {
  const signIn = useAction(api.account.signIn);
  const { begin } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let r: Awaited<ReturnType<typeof signIn>>;
    try {
      const deviceId = (await window.echo.session.deviceId()) ?? undefined;
      r = await signIn({ username, password, device: window.echo.device, deviceId });
    } catch (err) {
      setError(serverProblem(err));
      return;
    } finally {
      setBusy(false);
    }
    if (r.ok) await begin(r.sessionToken);
    else if ("needsCode" in r) setTicket(r.ticket);
    else setError(r.error);
  }

  if (ticket)
    return (
      <AuthFrame mode="Sign in" say="Codes change every 30 seconds." hints={[[["↵"], "continue"]]}>
        <SecondFactor ticket={ticket} onCancel={() => (setTicket(null), setPassword(""))} />
      </AuthFrame>
    );

  return (
    <AuthFrame mode="Sign in" say="This computer keeps you signed in, stored in the system keychain." hints={[[["↵"], "sign in"]]}>
      <form className="flex flex-col gap-5" onSubmit={submit}>
        <div>
          <div className="text-[11.5px] font-medium text-ink-faint">Welcome back</div>
          <h2 className="m-0 mt-1 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">Sign in to EchoMail</h2>
        </div>
        <Field label="Username" autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} mono />
        <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" variant="primary" size="lg" block keys={["↵"]} busy={busy} disabled={!username || !password}>
          Sign in
        </Button>
      </form>
      <div className="flex flex-col border-t border-line">
        <button className="flex h-10 items-center justify-between border-b border-line bg-transparent text-left text-ink-soft hover:text-ink" onClick={() => go("reset")}>
          Forgot password <span className="text-ink-faint">verify with Resend or a recovery code</span>
        </button>
        <button className="flex h-10 items-center justify-between bg-transparent text-left text-ink-soft hover:text-ink" onClick={() => go("create")}>
          New here <span className="text-ink-faint">create an account</span>
        </button>
      </div>
    </AuthFrame>
  );
}
