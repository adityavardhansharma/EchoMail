// Search: mail, with the desktop's operators, and actions next to it (the phone's command line).
import { useEffect, useState } from 'react'
import { useQuery } from 'convex/react'
import { ScrollView, ScrollViewContent, TextInput, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { api } from '../api'
import { useToken } from '../backend'
import type { IconName } from '../icons'
import { useNav } from '../nav'
import { useTheme } from '../theme'
import { Glyph, Icon, Press, RoundButton, T, shortTime, who } from '../ui'

const OPS = ['from:', 'to:', 'is:unread', 'has:attachment', 'in:all', 'label:']

export function SearchScreen() {
  const t = useTheme()
  const token = useToken()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [inputKey, setInputKey] = useState(0)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250)
    return () => clearTimeout(id)
  }, [q])
  const res = useQuery(api.mail.search, debounced.length >= 2 ? { sessionToken: token, q: debounced } : 'skip')
  const ql = q.trim().toLowerCase()
  const ACTIONS: { icon: IconName; label: string; run: () => void }[] = [
    { icon: 'compose', label: 'Compose', run: () => nav.push('Compose', { mode: 'new' }) },
    { icon: 'at', label: 'Aliases', run: () => nav.push('Tool', { tool: 'aliases' }) },
    { icon: 'stack', label: 'Catch up on unread', run: () => nav.push('CatchUp', { set: 'unread' }) },
    { icon: 'settings', label: 'Settings', run: () => nav.push('Tool', { tool: 'settings' }) },
  ]
  const actions = ql ? ACTIONS.filter((a) => a.label.toLowerCase().includes(ql)) : []

  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: 16, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        <View layout={{ flex: 1, height: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 24 }}>
          <Icon name="search" size={18} color={t.inkFaint} />
          <TextInput key={inputKey} defaultValue={q} placeholder="Search mail, people, actions" onTextChanged={(c) => setQ(c.text)} layout={{ flex: 1, height: 46 }} />
        </View>
        <RoundButton icon="close" onPress={() => nav.goBack()} size={48} />
      </View>
      <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingVertical: 12 }}>
        {OPS.map((op) => (
          <Press key={op} onPress={() => (setQ(op), setInputKey((k) => k + 1))} layout={{ height: 30, paddingHorizontal: 12, justifyContent: 'center' }} style={{ background: t.lift, cornerRadius: 15 }}>
            <T size={12} mono color={t.inkSoft}>{op}</T>
          </Press>
        ))}
      </View>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingBottom: insets.bottom + 40 }}>
          {actions.length ? <T size={11.5} mono color={t.inkFaint} layout={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 6 }}>Actions</T> : null}
          {actions.map((a) => (
            <Press key={a.label} onPress={a.run} layout={{ height: 52, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20 }}>
              <Icon name={a.icon} color={t.inkSoft} />
              <T size={15}>{a.label}</T>
            </Press>
          ))}
          <T size={11.5} mono color={t.inkFaint} layout={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: 6 }}>
            {debounced.length < 2 ? 'Type two letters or an operator' : res === undefined ? 'Searching…' : `${res.results.length} threads`}
          </T>
          {(res?.results ?? []).map((r) => (
            <Press key={r.id} onPress={() => nav.push('Thread', { id: r.id })} layout={{ flexDirection: 'row', gap: 14, paddingHorizontal: 20, paddingVertical: 10 }}>
              <View layout={{ width: 12, paddingTop: 6, alignItems: 'center' }}>
                <Glyph kind={r.kind} on={r.unread} />
              </View>
              <View layout={{ flex: 1, gap: 2 }}>
                <View layout={{ flexDirection: 'row', gap: 8 }}>
                  <T size={15} weight={r.unread ? 'semibold' : 'medium'} lines={1} layout={{ flex: 1 }}>{who(r.participants?.[0])}</T>
                  <T size={11.5} mono color={t.inkFaint}>{shortTime(r.lastMessageAt)}</T>
                </View>
                <T size={14} color={t.inkSoft} lines={1}>{r.subject}</T>
              </View>
            </Press>
          ))}
          {res?.errors?.length ? <T size={13} color={t.inkSoft} layout={{ paddingHorizontal: 20, paddingTop: 8 }}>{res.errors.join(' ')}</T> : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}
