import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";

type Me = NonNullable<FunctionReturnType<typeof api.sessions.me>>;

type SessionState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; token: string; me: Me | undefined };

type SessionApi = {
  state: SessionState;
  /** Store a new session token from sign in, sign up or reset. */
  begin(token: string): Promise<void>;
  signOut(everywhere?: boolean): Promise<void>;
  /** False when the OS keychain is unavailable and the session only lives until quit. */
  persisted: boolean;
};

const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  // The preload read the stored token while the page loaded, so the first frame can render the app.
  const [token, setToken] = useState<string | null | undefined>(() => window.echo?.session?.initial);
  const [persisted, setPersisted] = useState(true);
  const me = useQuery(api.sessions.me, token ? { sessionToken: token } : "skip");
  const touch = useMutation(api.sessions.touch);
  const signOutOne = useMutation(api.sessions.signOut);
  const signOutAll = useMutation(api.sessions.signOutEverywhere);

  useEffect(() => {
    if (window.echo.session.initial === undefined) window.echo.session.get().then((t) => setToken(t ?? null));
  }, []);

  useEffect(() => {
    if (token) void touch({ sessionToken: token });
  }, [token, touch]);

  // The server no longer knows this token (signed out elsewhere, password changed, expired).
  useEffect(() => {
    if (token && me === null) {
      void window.echo.session.clear();
      setToken(null);
    }
  }, [token, me]);

  const begin = useCallback(async (t: string) => {
    setPersisted(await window.echo.session.set(t));
    setToken(t);
  }, []);

  const signOut = useCallback(
    async (everywhere = false) => {
      if (token) await (everywhere ? signOutAll : signOutOne)({ sessionToken: token });
      await window.echo.session.clear();
      setToken(null);
    },
    [token, signOutAll, signOutOne],
  );

  const state: SessionState = useMemo(() => {
    if (token === undefined) return { status: "loading" };
    if (!token) return { status: "signedOut" };
    return { status: "signedIn", token, me: me ?? undefined };
  }, [token, me]);

  const value = useMemo(() => ({ state, begin, signOut, persisted }), [state, begin, signOut, persisted]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
