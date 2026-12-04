import { useState } from "react";
import { useSession } from "./lib/session";
import { useKey } from "./ui/kit";
import { CreateAccount } from "./screens/CreateAccount";
import { RecoveryCodes } from "./screens/RecoveryCodes";
import { ResetPassword } from "./screens/ResetPassword";
import { Shell } from "./screens/Shell";
import { SignIn } from "./screens/SignIn";
import { ComposeWindow } from "./screens/ComposeWindow";
import { composeDraftFromHash } from "../../shared/compose";

/** Set when this window was opened to hold one draft (pop-out compose). */
const popOutDraft = composeDraftFromHash(window.location.hash);

type AuthView = "signin" | "create" | "reset";

export function App() {
  const { state, begin } = useSession();
  const [view, setView] = useState<AuthView>("signin");
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);

  useKey("Escape", () => setView("signin"), { inFields: true, enabled: state.status === "signedOut" && view !== "signin" });

  if (state.status === "loading") return <div className="app" />;
  if (popOutDraft) return <ComposeWindow draftId={popOutDraft} signedIn={state.status === "signedIn"} />;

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
