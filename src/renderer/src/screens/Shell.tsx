import { useCallback, useState } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useSession } from "../lib/session";
import { ConnectResend, type Grant } from "../ui/ConnectResend";
import { Button, EchoLine, TitleBar, useKey } from "../ui/kit";

const MAILBOXES = ["Inbox", "Reply later", "Set aside", "Snoozed", "Drafts", "Sent", "Archive", "Trash"];

/** The signed-in window. Mail arrives in Phase 1; Phase 0 proves the account, session and Resend link. */
export function Shell() {
  const { state, signOut, persisted } = useSession();
  const reconnect = useAction(api.account.reconnectResend);
  const [reconnecting, setReconnecting] = useState(false);
  const [say, setSay] = useState<string | null>(null);
  const me = state.status === "signedIn" ? state.me : undefined;
  const token = state.status === "signedIn" ? state.token : "";
  const needsReconnect = me?.resend?.status === "reconnect";

  const onGrant = useCallback(
    async (grant: Grant) => {
      const r = await reconnect({ sessionToken: token, grant });
      if (!r.ok) return r.error;
      setReconnecting(false);
      setSay("Resend reconnected. Nothing was lost.");
      return null;
    },
    [reconnect, token],
  );

  useKey("q", () => void signOut(), { mod: true });

  return (
    <div className="app">
      <TitleBar crumb="/ inbox / all" />
      <div className="flex min-h-0 pr-2">
        <nav className="side" aria-label="Mailboxes">
          <div className="mb-2 flex h-8 items-center gap-2 px-1.5 font-semibold">
            <span className="av">{me?.username.slice(0, 2) ?? "··"}</span>
            <span className="truncate">{me?.username ?? "…"}</span>
          </div>
          {MAILBOXES.map((m, i) => (
            <button key={m} className={i === 0 ? "si on" : "si"} aria-current={i === 0 ? "page" : undefined}>
              {m}
            </button>
          ))}
          <span className="flex-1" />
          <div className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
            <div className="flex items-center justify-between px-2 text-[11.5px] text-ink-faint">
              <span>Resend</span>
              <span className="mono">{needsReconnect ? "needs reconnect" : me?.resend?.kind === "apiKey" ? "API key" : "connected"}</span>
            </div>
            <div className="flex items-center justify-between px-2 text-[11.5px] text-ink-faint">
              <span>Recovery codes left</span>
              <span className="mono">{me?.recoveryCodesLeft ?? "–"}</span>
            </div>
            <button className="si" onClick={() => void signOut()}>
              Sign out <span className="n inline-flex gap-1"><span className="k">Ctrl</span><span className="k">Q</span></span>
            </button>
          </div>
        </nav>
        <main className="sheet relative flex min-w-0 flex-1 flex-col">
          {needsReconnect && (
            <div className="flex items-center gap-3 border-b border-line bg-raised px-4 py-3">
              <span className="h-2 w-2 rotate-45 bg-ink" aria-hidden />
              <div className="flex-1 text-[13px]">
                <b className="font-semibold">Resend access was removed.</b>{" "}
                <span className="text-ink-soft">Your mail is safe here. Reconnect to keep sending and receiving.</span>
              </div>
              <Button variant="primary" onClick={() => setReconnecting(true)}>
                Reconnect Resend
              </Button>
            </div>
          )}
          {!persisted && (
            <div className="border-b border-dashed border-edge px-4 py-2.5 text-[12.5px] text-ink-soft">
              This computer has no keychain available, so you'll be asked to sign in again next time.
            </div>
          )}
          <div className="relative grid flex-1 place-items-center">
            <div className="rings pointer-events-none absolute inset-0" aria-hidden />
            <div className="relative flex flex-col items-center gap-2 text-center">
              <span className="mark mb-4" style={{ width: 48, height: 48, borderWidth: 2.5, background: "radial-gradient(circle, var(--ink) 0 7px, transparent 8px)" }} />
              <h1 className="m-0 text-[30px] leading-[34px] font-semibold tracking-[-0.03em]">Nothing here yet</h1>
              <p className="m-0 max-w-[360px] text-[13.5px] leading-[21px] text-ink-soft">Mail sent to your domains will show up here.</p>
            </div>
          </div>
        </main>
      </div>
      <EchoLine
        mode="Inbox"
        say={say ?? (me ? `Signed in as ${me.username}` : undefined)}
        hints={[
          [["Ctrl", "Q"], "sign out"],
        ]}
      />
      {reconnecting && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setReconnecting(false)}>
          <div className="dialog flex flex-col gap-4" role="dialog" aria-label="Reconnect Resend">
            <div className="flex items-center gap-3">
              <span className="mark" />
              <b className="flex-1 font-semibold">Reconnect Resend</b>
              <span className="k">Esc</span>
            </div>
            <p className="m-0 text-[13px] leading-[20px] text-ink-soft">Use the same Resend account as before. If it's a different one, mail delivery is set up there instead.</p>
            <ConnectResend onGrant={onGrant} cta="Reconnect with Resend" />
          </div>
        </div>
      )}
    </div>
  );
}
