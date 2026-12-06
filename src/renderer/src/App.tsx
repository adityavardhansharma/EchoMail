import { useState } from "react";
import { useSession } from "./lib/session";
import { useKey } from "./ui/kit";
import { CreateAccount } from "./screens/CreateAccount";
import { RecoveryCodes } from "./screens/RecoveryCodes";
import { ResetPassword } from "./screens/ResetPassword";
import { SignIn } from "./screens/SignIn";
// Part of this window's bundle, not a chunk fetched after the app starts: the inbox subscribes on the first
// render. Pop-out compose windows have their own entry (compose.tsx) and never load it.
import { Shell } from "./screens/Shell";

type AuthView = "signin" | "create" | "reset";

export function App() {
  const { state, begin } = useSession();
  const [view, setView] = useState<AuthView>("signin");
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);

  useKey("Escape", () => setView("signin"), { inFields: true, enabled: state.status === "signedOut" && view !== "signin" });

  if (state.status === "loading") return <div className="app" />;

  if (state.status === "signedIn") {
    if (freshCodes) return <RecoveryCodes codes={freshCodes} done={() => setFreshCodes(null)} />;
    return <Shell />;
  }

  if (view === "create")
    return (
      <CreateAccount
        back={() => setView("signin")}
        created={async (token, codes) => {
          setFreshCodes(codes);
          await begin(token);
          setView("signin");
        }}
      />
    );
  if (view === "reset") return <ResetPassword back={() => setView("signin")} />;
  return <SignIn go={setView} />;
}
