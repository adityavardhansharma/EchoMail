// Small values kept across launches. MMKV lives in the app's private storage; the session token is stored per
// deployment, like the desktop's session-<host>.bin, so a dev build can't sign the release build out.
import { MMKV } from 'nitro-mmkv'
import { CONVEX_URL } from './config'

const kv = new MMKV({ id: 'echomail' })
const host = CONVEX_URL.replace(/^https?:\/\//, '').replace(/\/.*$/, '')

export const storage = {
  sessionToken(): string | null {
    return kv.getString(`session-${host}`) ?? null
  },
  setSessionToken(token: string | null) {
    if (token) kv.set(`session-${host}`, token)
    else kv.remove(`session-${host}`)
  },
  /** A stable id for this install, so a known phone skips the stricter sign-in rate limit. */
  deviceId(): string {
    const kept = kv.getString('deviceId')
    if (kept) return kept
    const id = (globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID()
    kv.set('deviceId', id)
    return id
  },
  getJson<T>(key: string): T | null {
    const raw = kv.getString(key)
    if (!raw) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      return null
    }
  },
  setJson(key: string, value: unknown) {
    kv.set(key, JSON.stringify(value))
  },
  remove(key: string) {
    kv.remove(key)
  },
}
