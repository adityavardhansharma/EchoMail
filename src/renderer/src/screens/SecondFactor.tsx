import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useSession } from "../lib/session";
import { Button, ErrorNote, Field } from "../ui/kit";
import { serverProblem } from "../lib/serverError";

/** The code step after a right password (or a Resend reset) on an account with two-factor sign-in. */
export function SecondFactor({ ticket, onCancel }: { ticket: string; onCancel: () => void }) {
  const complete = useAction(api.account.completeWithCode);
  const { begin } = useSession();
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        let r: Awaited<ReturnType<typeof complete>>;
        try {
          r = await complete({ ticket, code });
        } catch (err) {
          setError(serverProblem(err));
          return;
        } finally {
          setBusy(false);
        }
        if (r.ok) await begin(r.sessionToken);
        else setError(r.error);
      }}
    >
      <div>
        <div className="text-[11.5px] font-medium text-ink-faint">Two-factor sign-in</div>
        <h2 className="m-0 mt-1 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">{recovery ? "Use a recovery code" : "Enter your code"}</h2>
        <p className="mt-2 mb-0 text-[13px] leading-[20px] text-ink-soft">
          {recovery ? "Each recovery code works once. Set up two-factor again afterwards if your phone is gone." : "Open your authenticator app and type the 6-digit code for EchoMail."}
        </p>
      </div>
      <Field
        label={recovery ? "Recovery code" : "Code"}
        mono
        autoFocus
        autoComplete="one-time-code"
        inputMode={recovery ? "text" : "numeric"}
        placeholder={recovery ? "XXXX-XXXX" : "123 456"}
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" variant="primary" size="lg" block keys={["↵"]} busy={busy} disabled={code.replace(/\W/g, "").length < 6}>
        Continue
      </Button>
      <div className="flex justify-between">
        <Button variant="ghost" onClick={() => (setRecovery((x) => !x), setCode(""), setError(null))}>
          {recovery ? "Use the app code" : "Use a recovery code"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Start over
        </Button>
      </div>
    </form>
  );
}
