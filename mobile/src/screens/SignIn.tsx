// Sign in (and the two-factor step). A one-way door: once signed in, Back from the inbox leaves the app.
import { useState } from 'react'
import { ScrollView, ScrollViewContent, View, useKeyboardInset, useSafeAreaInsets } from 'nitro-ui-renderer'
import { api } from '../api'
import { convex, useSession } from '../backend'
import { DEVICE_NAME } from '../config'
import { haptic } from '../feedback'
import { storage } from '../storage'
import { useTheme } from '../theme'
import { Button, Field, T } from '../ui'

export function SignInScreen() {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const { begin } = useSession()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [ticket, setTicket] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refuse = (msg: string) => {
    haptic('reject')
    setError(msg)
  }

  const signIn = async () => {
    if (!username.trim()) return refuse('Enter your username.')
    if (!password) return refuse('Enter your password.')
    setBusy(true)
    setError(null)
    try {
      const r = await convex.action(api.account.signIn, { username: username.trim(), password, device: DEVICE_NAME, deviceId: storage.deviceId() })
      if (r.ok) begin(r.sessionToken)
      else if (r.needsCode && r.ticket) setTicket(r.ticket)
      else refuse(r.error)
    } catch {
      refuse('Can’t reach EchoMail. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  const confirmCode = async () => {
    if (!ticket) return
    if (!code.trim()) return refuse('Enter the 6-digit code, or a recovery code.')
    setBusy(true)
    try {
      const r = await convex.action(api.account.completeWithCode, { ticket, code: code.trim() })
      if (r.ok) begin(r.sessionToken)
      else refuse(r.error)
    } catch {
      refuse('Can’t reach EchoMail. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: insets.top + 64, paddingHorizontal: 24, paddingBottom: insets.bottom + keyboard + 40, gap: 20 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View layout={{ width: 22, height: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 }} style={{ borderColor: t.edge, cornerRadius: 11 }}>
              <View layout={{ width: 6, height: 6 }} style={{ background: t.ink, cornerRadius: 3 }} />
            </View>
            <T size={16} weight="semibold">EchoMail</T>
          </View>
          {ticket ? (
            <View layout={{ gap: 18 }}>
              <T size={28} weight="semibold">Two-factor sign-in</T>
              <T size={15} lineHeight={23} color={t.inkSoft}>Enter the 6-digit code from your authenticator app. A recovery code works too.</T>
              <Field label="Code" placeholder="123 456" onChange={(v) => (setCode(v), setError(null))} error={error} />
              <Button title={busy ? 'Checking…' : 'Continue'} onPress={() => void confirmCode()} disabled={busy} />
              <Button title="Use another account" kind="ghost" onPress={() => (setTicket(null), setCode(''), setError(null))} />
            </View>
          ) : (
            <View layout={{ gap: 18 }}>
              <T size={28} weight="semibold">Welcome back</T>
              <T size={15} lineHeight={23} color={t.inkSoft}>Sign in with the username and password you use on your computer.</T>
              <Field label="Username" placeholder="mira" onChange={(v) => (setUsername(v), setError(null))} />
              <Field label="Password" secret onChange={(v) => (setPassword(v), setError(null))} error={error} />
              <Button title={busy ? 'Signing in…' : 'Sign in'} onPress={() => void signIn()} disabled={busy} />
              <T size={12.5} color={t.inkFaint} lineHeight={19}>New to EchoMail? Create your account on the desktop app for now: it connects your Resend account and sets up your domain. Account creation comes to the phone next.</T>
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}
