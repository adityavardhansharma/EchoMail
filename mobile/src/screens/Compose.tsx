// Writing: a server draft from the first keystroke (drafts.start), saved as you type, sent through the same
// send queue as desktop (drafts.queueSend). Undo in the echo cancels the send while it's held.
import { useEffect, useRef, useState } from 'react'
import { useQuery } from 'convex/react'
import { ScrollView, ScrollViewContent, TextInput, View, useKeyboardInset, useSafeAreaInsets } from 'nitro-ui-renderer'
import { api } from '../api'
import { convex, useToken } from '../backend'
import { echo, haptic } from '../feedback'
import { useNav, useParams } from '../nav'
import { useTheme } from '../theme'
import { Icon, Press, RoundButton, T } from '../ui'

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/

export function ComposeScreen() {
  const t = useTheme()
  const token = useToken()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const params = useParams<'Compose'>()
  const [draftId, setDraftId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const fields = useRef({ to: '', subject: '', body: '' })
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draft = useQuery(api.drafts.get, draftId ? { sessionToken: token, draftId } : 'skip')

  useEffect(() => {
    convex
      .mutation(api.drafts.start, { sessionToken: token, mode: params.mode, messageId: params.messageId, to: params.to })
      .then(async (id) => {
        if (params.subject) await convex.mutation(api.drafts.save, { sessionToken: token, draftId: id, subject: params.subject })
        setDraftId(id)
      })
      .catch((e: Error) => setStartError(e.message))
  }, [])

  useEffect(() => {
    if (draft) fields.current = { to: draft.to, subject: draft.subject, body: draft.body }
  }, [draft?.id])

  const save = () => {
    if (!draftId) return Promise.resolve()
    if (saveTimer.current) clearTimeout(saveTimer.current)
    return convex.mutation(api.drafts.save, { sessionToken: token, draftId, ...fields.current }).then(() => undefined)
  }
  const edit = (k: 'to' | 'subject' | 'body', v: string) => {
    fields.current = { ...fields.current, [k]: v }
    if (k === 'to' && error) setError(null)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => void save(), 600)
  }

  const close = async () => {
    await save().catch(() => {})
    const f = fields.current
    if (f.to || f.subject || f.body.trim()) echo('Draft saved', 'in Drafts')
    nav.goBack()
  }

  const send = async () => {
    if (!draftId) return
    const parts = fields.current.to.split(',').map((x) => x.trim().replace(/^.*<(.+)>$/, '$1')).filter(Boolean)
    if (!parts.length) return refuse('Add someone to send to.')
    if (!parts.every((p) => EMAIL.test(p))) return refuse('Check this address. It needs a name, @ and a domain.')
    try {
      await save()
      await convex.mutation(api.drafts.queueSend, { sessionToken: token, draftId })
      haptic('confirm')
      const id = draftId
      echo('Sending', `to ${parts[0]}`, () => {
        void convex.mutation(api.drafts.cancelSend, { sessionToken: token, draftId: id }).then(() => echo('Send cancelled', 'back in Drafts'))
      }, 8000)
      nav.goBack()
    } catch (e) {
      refuse(e instanceof Error ? e.message : 'That didn’t send. Try again.')
    }
  }
  const refuse = (msg: string) => {
    haptic('reject')
    setError(msg)
  }

  useEffect(() => {
    nav.setOptions({ onAndroidBackPress: () => void close() })
  }, [draftId])

  const title = params.mode === 'reply' ? 'Reply' : params.mode === 'replyAll' ? 'Reply all' : params.mode === 'forward' ? 'Forward' : 'New message'
  const ready = !!draft

  return (
    <View layout={{ flex: 1 }} style={{ background: t.raised }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <RoundButton icon="down" onPress={() => void close()} />
        <T size={15} weight="semibold">{title}</T>
        <View layout={{ width: 44 }} />
      </View>
      {startError ? <T size={14} color={t.ink} layout={{ padding: 20 }}>{startError}</T> : null}
      {ready ? (
        <ScrollView layout={{ flex: 1 }}>
          <ScrollViewContent layout={{ paddingBottom: insets.bottom + keyboard + 110 }}>
            <Line label="To">
              <TextInput defaultValue={draft.to} placeholder="Name or address" onTextChanged={(c) => edit('to', c.text)} layout={{ flex: 1, height: 48 }} />
            </Line>
            {error ? (
              <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center', paddingLeft: 96, paddingRight: 20, paddingTop: 8 }}>
                <Icon name="spam" size={16} />
                <T size={12.5} layout={{ flexShrink: 1 }}>{error}</T>
              </View>
            ) : null}
            <Line label="Subject">
              <TextInput defaultValue={draft.subject} placeholder="Subject" onTextChanged={(c) => edit('subject', c.text)} layout={{ flex: 1, height: 48 }} />
            </Line>
            <TextInput multiline defaultValue={draft.body} placeholder="Write here" onTextChanged={(c) => edit('body', c.text)} layout={{ minHeight: 320, paddingHorizontal: 20, paddingVertical: 16 }} />
          </ScrollViewContent>
        </ScrollView>
      ) : (
        <T size={14} color={t.inkFaint} layout={{ padding: 20 }}>{startError ? '' : 'Starting a draft…'}</T>
      )}
      <Press
        onPress={() => void send()}
        layout={{ position: 'absolute', right: 16, bottom: insets.bottom + keyboard + 16, width: 60, height: 60, alignItems: 'center', justifyContent: 'center' }}
        style={{ background: t.primary, cornerRadius: 30, opacity: ready ? 1 : 0.4 }}
      >
        <Icon name="up" size={24} color={t.onPrimary} />
      </Press>
    </View>
  )
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  const t = useTheme()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, height: 52, borderWidth: 0 }} style={{ borderColor: t.line }}>
      <T size={14} color={t.inkFaint} layout={{ width: 64 }}>{label}</T>
      {children}
      <View layout={{ position: 'absolute', left: 20, right: 0, bottom: 0, height: 1 }} style={{ background: t.line }} />
    </View>
  )
}
