// A draft in its own window: write while the main window stays free to read, search and copy from other mail.
// The draft itself is the shared state (it autosaves), so both windows always agree. Sending hands the undo to the main window.
import { useEffect } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { MailProvider, useEcho, useMail } from "../lib/mail";
import { Compose } from "../mail/Compose";
import { Kbd, TitleBar } from "../ui/kit";

/** Only this re-renders when the echo changes, not the draft above it. */
function EchoSay() {
  const echo = useEcho();
  return echo ? <span className="echo-say">{echo.text}</span> : <span>Saved as you type. The main window stays free.</span>;
}

function Inner({ draftId }: { draftId: Id<"drafts"> }) {
  const { token } = useMail();
  const draft = useQuery(api.drafts.get, { sessionToken: token, draftId });
  useEffect(() => {
    document.title = draft?.subject ? `${draft.subject} · EchoMail` : "New message · EchoMail";
  }, [draft?.subject]);
  const close = () => window.echo.window.close();
  return (
    <div className="app compose-app relative">
      <TitleBar crumb="/ compose" />
      <div className="flex min-h-0 px-2">
        <main className="sheet relative flex min-w-0 flex-1 flex-col">
          <Compose
            draftId={draftId}
            onClose={close}
            onSent={(threadId) => {
              window.echo.compose.relay({ type: "sent", threadId });
              close();
            }}
            onQueued={(q) => {
              window.echo.compose.relay({ type: "queued", draftId: q.draftId, sendAt: q.sendAt, kind: q.kind });
              close();
            }}
            onPopIn={() => window.echo.compose.popIn(draftId)}
          />
        </main>
      </div>
      <footer className="echo" role="status" aria-live="polite">
        <EchoSay />
        <span className="flex-1" />
        {[
          [["Ctrl", "↵"], "send"],
          [["Ctrl", "⇧", "O"], "back to main window"],
          [["Esc"], "close, keep draft"],
        ].map(([keys, label]) => (
          <span key={label as string} className="echo-hint">
            <Kbd keys={keys as string[]} />
            {label}
          </span>
        ))}
      </footer>
    </div>
  );
}

export function ComposeWindow({ draftId, signedIn }: { draftId: string; signedIn: boolean }) {
  if (!signedIn)
    return (
      <div className="app compose-app">
        <TitleBar crumb="/ compose" />
        <div className="grid place-items-center p-8 text-center text-[13px] text-ink-soft">Sign in from the main EchoMail window, then open the draft again.</div>
      </div>
    );
  return (
    <MailProvider>
      <Inner draftId={draftId as Id<"drafts">} />
    </MailProvider>
  );
}
