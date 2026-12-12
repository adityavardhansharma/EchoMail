// The Convex client and the signed-in session.
import './runtime/shims'
import { ConvexReactClient, useQuery } from 'convex/react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, type Me } from './api'
import { CONVEX_URL } from './config'
import { BrowserWebSocket } from './runtime/shims'
import { storage } from './storage'

export const convex = new ConvexReactClient(CONVEX_URL, {
  webSocketConstructor: BrowserWebSocket as never,
  unsavedChangesWarning: false,
})

type SessionApi = {
  token: string | null
  me: Me | undefined
  begin(token: string): void
  signOut(everywhere?: boolean): Promise<void>
}

const Ctx = createContext<SessionApi | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => storage.sessionToken())
  const me = useQuery(api.sessions.me, token ? { sessionToken: token } : 'skip')

  useEffect(() => {
    if (token) void convex.mutation(api.sessions.touch, { sessionToken: token }).catch(() => {})
  }, [token])

  // The server no longer knows this token: signed out elsewhere, password changed, or expired.
  useEffect(() => {
    if (token && me === null) {
      storage.setSessionToken(null)
      setToken(null)
    }
  }, [token, me])

  const begin = useCallback((t: string) => {
    storage.setSessionToken(t)
    setToken(t)
  }, [])

  const signOut = useCallback(
    async (everywhere = false) => {
      if (token) {
        await convex.mutation(everywhere ? api.sessions.signOutEverywhere : api.sessions.signOut, { sessionToken: token }).catch(() => {})
      }
      storage.setSessionToken(null)
      setToken(null)
    },
    [token],
  )

  const value = useMemo(() => ({ token, me: me ?? undefined, begin, signOut }), [token, me, begin, signOut])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): SessionApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}

/** The token of a signed-in screen. Screens behind the sign-in gate always have one. */
export function useToken(): string {
  const t = useSession().token
  if (!t) throw new Error('useToken while signed out')
  return t
}
