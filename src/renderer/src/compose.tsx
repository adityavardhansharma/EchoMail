// A pop-out compose window (compose.html#compose=<draftId>): the editor only, never the mail window's code.
import "./lib/boot";
import { mount } from "./mount";
import { useSession } from "./lib/session";
import { ComposeWindow } from "./screens/ComposeWindow";
import { composeDraftFromHash } from "../../shared/compose";

if (import.meta.env.DEV) {
  const { installDevBridge } = await import("./lib/devBridge");
  installDevBridge();
}

const draftId = composeDraftFromHash(window.location.hash);

function ComposeApp() {
  const { state } = useSession();
  if (state.status === "loading" || !draftId) return <div className="app" />;
  return <ComposeWindow draftId={draftId} signedIn={state.status === "signedIn"} />;
}

mount(<ComposeApp />);
