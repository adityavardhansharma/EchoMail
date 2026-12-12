// Tools from Places. Aliases and Settings are complete on the phone; the rest say so plainly and link to desktop.
import { useState } from 'react'
import { useQuery } from 'convex/react'
import { ScrollView, ScrollViewContent, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { api, type Alias } from '../api'
import { convex, useSession, useToken } from '../backend'
import { echo, haptic } from '../feedback'
import { useNav, useParams } from '../nav'
import { TOOLS } from '../places'
import { threads } from '../store'
import { useTheme } from '../theme'
import { Button, EchoStrip, Field, Icon, Press, RoundButton, Sheet, SheetRow, T } from '../ui'

export function ToolScreen() {
  const { tool } = useParams<'Tool'>()
  const t = useTheme()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const meta = TOOLS.find((x) => x.tool === tool)
  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <RoundButton icon="back" onPress={() => nav.goBack()} />
        <T size={22} weight="semibold">{meta?.label ?? 'Tool'}</T>
      </View>
      {tool === 'aliases' ? <Aliases /> : tool === 'settings' ? <Settings /> : <NotYet label={meta?.label ?? 'This'} />}
      <EchoStrip lift={-70} />
    </View>
  )
}

function NotYet({ label }: { label: string }) {
  const t = useTheme()
  return (
    <View layout={{ padding: 24, gap: 12 }}>
      <View layout={{ padding: 18, gap: 8, borderWidth: 1 }} style={{ borderColor: t.edge, cornerRadius: 18 }}>
        <T size={16} weight="semibold">{`${label} comes to the phone in the next update`}</T>
        <T size={14} lineHeight={21} color={t.inkSoft}>It works on the desktop app today, and everything you change there shows up here.</T>
      </View>
    </View>
  )
}

function Aliases() {
  const t = useTheme()
  const token = useToken()
  const insets = useSafeAreaInsets()
  const data = useQuery(api.aliases.list, { sessionToken: token })
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? []
  const [form, setForm] = useState(false)
  const toggle = async (a: Alias) => {
    haptic(a.on ? 'toggleOff' : 'toggleOn')
    await convex.mutation(api.aliases.update, { sessionToken: token, id: a.id, on: !a.on })
    echo(a.on ? `Turned off ${a.local}@` : `Turned on ${a.local}@`, a.on ? 'mail to it is blocked from now on' : 'mail to it arrives again')
  }
  return (
    <View layout={{ flex: 1 }}>
      <T size={11.5} mono color={t.inkFaint} layout={{ paddingHorizontal: 20, paddingBottom: 8 }}>
        {data ? `${data.aliases.length} aliases${data.domain ? ' · ' + data.domain.name : ''}` : 'Loading…'}
      </T>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingBottom: insets.bottom + 110 }}>
          {data && !data.domain ? <T size={14} color={t.inkSoft} layout={{ padding: 20 }}>Add a verified domain first. Aliases live on it.</T> : null}
          {(data?.aliases ?? []).map((a) => (
            <View key={a.id} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, minHeight: 64, paddingVertical: 8 }}>
              <View layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 20 }}>
                <Icon name="at" size={18} color={t.inkSoft} />
              </View>
              <View layout={{ flex: 1, gap: 3 }}>
                <T size={13.5} mono lines={1}>{a.address}</T>
                <T size={11.5} mono color={t.inkFaint} lines={1}>{`${a.label || 'No label'}${a.on ? '' : ' · turned off'}`}</T>
              </View>
              <Press onPress={() => void toggle(a)} layout={{ width: 44, height: 26, borderWidth: a.on ? 0 : 1 }} style={{ background: a.on ? t.ink : t.edge, borderColor: t.edge, cornerRadius: 13 }}>
                <View layout={{ position: 'absolute', top: 3, left: a.on ? 21 : 3, width: 20, height: 20 }} style={{ background: a.on ? t.base : t.inkSoft, cornerRadius: 10 }} />
              </Press>
            </View>
          ))}
        </ScrollViewContent>
      </ScrollView>
      <Press onPress={() => setForm(true)} layout={{ position: 'absolute', right: 16, bottom: insets.bottom + 16, height: 56, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8 }} style={{ background: t.primary, cornerRadius: 28 }}>
        <Icon name="plus" size={20} color={t.onPrimary} />
        <T size={15} weight="semibold" color={t.onPrimary}>New alias</T>
      </Press>
      {form ? <NewAlias domainId={data?.domain?.id} addresses={addresses.map((a) => ({ id: a._id, address: a.address }))} onClose={() => setForm(false)} /> : null}
    </View>
  )
}

/** The New alias form: random or your own name, a label, which inbox, a note. */
function NewAlias({ domainId, addresses, onClose }: { domainId?: string; addresses: { id: string; address: string }[]; onClose: () => void }) {
  const t = useTheme()
  const token = useToken()
  const [mode, setMode] = useState<'random' | 'custom'>('random')
  const [seed, setSeed] = useState(1)
  const [name, setName] = useState('')
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [dest, setDest] = useState(addresses[0]?.id)
  const [error, setError] = useState<string | null>(null)
  const suggestion = useQuery(api.aliases.suggestName, mode === 'random' ? { sessionToken: token, domainId, seed } : 'skip')
  const preview = mode === 'random' ? (suggestion?.address ?? '…') : `${name.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'name'}@${suggestion?.domain ?? 'your alias domain'}`
  const save = async () => {
    if (mode === 'custom' && !name.trim()) {
      haptic('reject')
      return setError('Add a name, or switch to Random.')
    }
    try {
      const local = mode === 'random' ? suggestion?.address.split('@')[0] : name.trim().toLowerCase()
      await convex.mutation(api.aliases.create, { sessionToken: token, domainId, local, suggested: mode === 'random', label: label.trim(), note: note.trim() || undefined, toAddressId: dest })
      haptic('confirm')
      echo(`Created ${local}@`, label.trim() || 'No label yet')
      onClose()
    } catch (e) {
      haptic('reject')
      setError(e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, '').split('\n')[0] : 'That didn’t save.')
    }
  }
  return (
    <Sheet title="New alias" onClose={onClose}>
      <View layout={{ gap: 14, paddingHorizontal: 6 }}>
        <View layout={{ padding: 14, gap: 4, borderWidth: 1 }} style={{ background: t.base, borderColor: t.line, cornerRadius: 18 }}>
          <T size={16} mono>{preview}</T>
          <T size={11} mono color={t.inkFaint}>replies go out from this address</T>
        </View>
        <View layout={{ flexDirection: 'row', padding: 4, gap: 4 }} style={{ background: t.well, cornerRadius: 14 }}>
          {(['random', 'custom'] as const).map((m) => (
            <Press key={m} onPress={() => (setMode(m), setError(null))} layout={{ flex: 1, height: 36, alignItems: 'center', justifyContent: 'center' }} style={{ background: mode === m ? t.raised : 0x00000000, cornerRadius: 10 }}>
              <T size={13} weight={mode === m ? 'medium' : 'regular'} color={mode === m ? t.ink : t.inkSoft}>{m === 'random' ? 'Random' : 'Custom'}</T>
            </Press>
          ))}
        </View>
        {mode === 'random' ? (
          <Press onPress={() => setSeed((s) => s + 1)} layout={{ height: 40, alignSelf: 'flex-start', paddingHorizontal: 14, justifyContent: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 20 }}>
            <T size={13} weight="medium">Shuffle</T>
          </Press>
        ) : (
          <Field label="Name" placeholder="netflix" onChange={(v) => (setName(v), setError(null))} error={error} />
        )}
        <Field label="Label" placeholder="What it’s for, like Netflix" onChange={setLabel} />
        <View layout={{ gap: 6 }}>
          <T size={12.5} weight="medium" color={t.inkSoft}>Delivers to</T>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {addresses.map((a) => (
              <Press key={a.id} onPress={() => setDest(a.id)} layout={{ height: 34, paddingHorizontal: 12, justifyContent: 'center', borderWidth: 1 }} style={{ background: dest === a.id ? t.lift : 0x00000000, borderColor: dest === a.id ? t.edge : t.line, cornerRadius: 17 }}>
                <T size={12} mono>{a.address.split('@')[0] + '@'}</T>
              </Press>
            ))}
          </View>
        </View>
        <Field label="Note" placeholder="Optional" onChange={setNote} />
        {mode === 'random' && error ? <T size={12.5}>{error}</T> : null}
        <Button title="Save alias" onPress={() => void save()} />
      </View>
    </Sheet>
  )
}

function Settings() {
  const t = useTheme()
  const { me, signOut } = useSession()
  const [confirm, setConfirm] = useState(false)
  const leave = async (everywhere: boolean) => {
    setConfirm(false)
    threads.clear()
    await signOut(everywhere)
  }
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingBottom: 120 }}>
        <T size={11.5} mono color={t.inkFaint} layout={{ paddingHorizontal: 20, paddingBottom: 12 }}>{me ? `Signed in as ${me.username}` : ''}</T>
        {[
          ['Views and features', 'Classic list · Catch up and Focus on the phone'],
          ['Swipes and haptics', 'Done · Pin · Reply later · Snooze, full haptics'],
          ['Writing', 'Signatures, templates and undo send follow your desktop settings'],
          ['Notifications', 'Arrives with push in the next update'],
        ].map(([title, sub]) => (
          <View key={title} layout={{ paddingHorizontal: 20, paddingVertical: 12, gap: 3 }}>
            <T size={15}>{title}</T>
            <T size={12.5} color={t.inkSoft}>{sub}</T>
          </View>
        ))}
        <View layout={{ height: 1, marginVertical: 8, marginHorizontal: 20 }} style={{ background: t.line }} />
        <Press onPress={() => setConfirm(true)} layout={{ paddingHorizontal: 20, paddingVertical: 14, flexDirection: 'row', gap: 14, alignItems: 'center' }}>
          <Icon name="out" color={t.inkSoft} />
          <T size={15}>Sign out</T>
        </Press>
        {confirm ? (
          <Sheet title="Sign out of this phone?" onClose={() => setConfirm(false)}>
            <T size={14} color={t.inkSoft} lineHeight={21} layout={{ paddingHorizontal: 14, paddingBottom: 12 }}>Your mail stays on EchoMail. Drafts are kept. You can sign in again any time.</T>
            <SheetRow icon="out" label="Sign out" onPress={() => void leave(false)} />
            <SheetRow icon="lock" label="Sign out everywhere" onPress={() => void leave(true)} />
          </Sheet>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  )
}
