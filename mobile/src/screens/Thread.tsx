// A thread: its messages, the thread dock (Done, Later, Snooze, More) and the circle, which replies.
import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { ScrollView, ScrollViewContent, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { act, snoozeOptions, type Act } from '../actions'
import { api, type ThreadMessage } from '../api'
import { useToken } from '../backend'
import { clearEcho } from '../feedback'
import { useNav, useParams } from '../nav'
import { selectThreads, threads, useThreadsVersion } from '../store'
import { useTheme } from '../theme'
import { Dock, EchoStrip, Icon, Press, RoundButton, Sheet, SheetRow, T, shortTime, who } from '../ui'

const KIND_LABEL = { person: 'People', newsletter: 'Newsletter', record: 'Record', update: 'Update' }

export function ThreadScreen() {
  const t = useTheme()
  const token = useToken()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const { id, focus } = useParams<'Thread'>()
  useThreadsVersion()
  const data = useQuery(api.mail.thread, { sessionToken: token, threadId: id })
  const row = threads.get(id)
  const [sheet, setSheet] = useState<null | 'snooze' | 'more'>(null)

  // Opening reads it.
  useEffect(() => {
    if (row?.unread) void act(token, [id], 'read', { silent: true })
  }, [id])

  useEffect(() => {
    nav.setOptions({ onAndroidBackPress: sheet ? () => setSheet(null) : undefined })
  }, [sheet])

  /** In Focus mode the next thread follows; otherwise back to the list. */
  const after = () => {
    if (focus) {
      const next = selectThreads({ box: focus }).find((r) => r.id !== id && r.unread) ?? selectThreads({ box: focus }).find((r) => r.id !== id)
      if (next) return nav.replace ? nav.replace('Thread', { id: next.id, focus }) : nav.push('Thread', { id: next.id, focus })
    }
    nav.goBack()
  }
  const doAct = (a: Act, until?: { at: number; when: string }) => {
    void act(token, [id], a, until ? { until: until.at, untilLabel: until.when } : {})
    if (a !== 'pin' && a !== 'unpin' && a !== 'unread') after()
  }

  const messages: ThreadMessage[] = data?.messages ?? []
  const subject = data?.subject ?? row?.subject ?? ''
  const kind = data?.kind ?? row?.kind ?? 'person'
  const last = messages[messages.length - 1]

  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 6, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <RoundButton icon="back" onPress={() => (clearEcho(), nav.goBack())} />
        {focus ? <T size={11.5} mono color={t.inkFaint}>Focus</T> : null}
        <RoundButton icon="more" onPress={() => setSheet('more')} />
      </View>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: insets.bottom + 150, gap: 16 }}>
          <T size={24} weight="semibold" lineHeight={30}>{subject || '(no subject)'}</T>
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <View layout={{ height: 26, paddingHorizontal: 10, justifyContent: 'center' }} style={{ background: t.lift, cornerRadius: 13 }}>
              <T size={12} color={t.inkSoft}>{KIND_LABEL[kind]}</T>
            </View>
            {row?.starred ? (
              <View layout={{ height: 26, paddingHorizontal: 10, flexDirection: 'row', gap: 6, alignItems: 'center' }} style={{ background: t.lift, cornerRadius: 13 }}>
                <Icon name="pin" size={13} color={t.inkSoft} />
                <T size={12} color={t.inkSoft}>Pinned</T>
              </View>
            ) : null}
          </View>
          {data === undefined ? <T size={14} color={t.inkFaint}>Opening…</T> : null}
          {data === null ? <T size={14} color={t.inkSoft}>This thread is gone. It may have been deleted on another device.</T> : null}
          {messages.map((m, i) => (
            <Message key={m.id} m={m} open={i === messages.length - 1 || messages.length <= 2} token={token} />
          ))}
        </ScrollViewContent>
      </ScrollView>
      <EchoStrip />
      <Dock
        items={[
          { icon: 'check', label: 'Done', onPress: () => doAct('done') },
          { icon: 'later', label: 'Reply later', onPress: () => doAct('later') },
          { icon: 'snooze', label: 'Snooze', onPress: () => setSheet('snooze') },
          { icon: 'more', label: 'More', onPress: () => setSheet('more') },
        ]}
        circle="reply"
        onCircle={() => last && nav.push('Compose', { mode: 'reply', messageId: last.id })}
      />
      {sheet === 'snooze' ? (
        <Sheet title="Snooze until" onClose={() => setSheet(null)}>
          {snoozeOptions().map((o) => (
            <SheetRow key={o.label} label={o.label} detail={o.when} onPress={() => (setSheet(null), doAct('snooze', o))} />
          ))}
        </Sheet>
      ) : null}
      {sheet === 'more' ? (
        <Sheet onClose={() => setSheet(null)}>
          {last ? <SheetRow icon="replyall" label="Reply all" onPress={() => (setSheet(null), nav.push('Compose', { mode: 'replyAll', messageId: last.id }))} /> : null}
          {last ? <SheetRow icon="forward" label="Forward" onPress={() => (setSheet(null), nav.push('Compose', { mode: 'forward', messageId: last.id }))} /> : null}
          <SheetRow icon="aside" label="Set aside" onPress={() => (setSheet(null), doAct('aside'))} />
          <SheetRow icon="pin" label={row?.starred ? 'Unpin' : 'Pin'} onPress={() => (setSheet(null), doAct(row?.starred ? 'unpin' : 'pin'))} />
          <SheetRow icon="unread" label="Mark unread" onPress={() => (setSheet(null), doAct('unread'), nav.goBack())} />
          <SheetRow icon="spam" label="Mark as spam" onPress={() => (setSheet(null), doAct('spam'))} />
          <SheetRow icon="trash" label="Move to trash" onPress={() => (setSheet(null), doAct('trash'))} />
        </Sheet>
      ) : null}
    </View>
  )
}

function Message({ m, open, token }: { m: ThreadMessage; open: boolean; token: string }) {
  const t = useTheme()
  const [expanded, setExpanded] = useState(open)
  const needsBody = expanded && m.text == null && m.bodyIncluded === false
  const body = useQuery(api.mail.body, needsBody ? { sessionToken: token, messageId: m.id } : 'skip')
  const text = (m.text ?? body?.text ?? stripHtml(m.html ?? body?.html ?? '')) || m.snippet
  const outgoing = m.direction === 'out'
  return (
    <View layout={{ gap: 10, paddingTop: 12, borderWidth: 0 }}>
      <Press onPress={() => setExpanded((e) => !e)} layout={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <View layout={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }} style={{ background: t.lift, cornerRadius: 18 }}>
          <T size={14} weight="semibold">{who(m.from).slice(0, 1).toUpperCase()}</T>
        </View>
        <View layout={{ flex: 1 }}>
          <T size={15} weight="semibold" color={outgoing ? t.inkSoft : t.ink} lines={1}>{outgoing ? 'You' : who(m.from)}</T>
          <T size={11} mono color={t.inkFaint} lines={1}>{`${shortTime(m.date)} · ${m.from.address}`}</T>
        </View>
      </Press>
      <T size={15} lineHeight={24} color={expanded ? t.ink : t.inkSoft} lines={expanded ? 0 : 2}>{text.trim()}</T>
      {expanded && m.attachments?.length ? (
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {m.attachments.map((a, i) => (
            <View key={i} layout={{ height: 30, paddingHorizontal: 12, flexDirection: 'row', gap: 6, alignItems: 'center', borderWidth: 1 }} style={{ borderColor: t.line, cornerRadius: 15 }}>
              <Icon name="attach" size={14} color={t.inkSoft} />
              <T size={12} mono color={t.inkSoft} lines={1}>{a.filename ?? a.name ?? 'Attachment'}</T>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** Reading view for HTML mail until the sandboxed WebView lands: text only, no remote content, nothing runs. */
function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
}
