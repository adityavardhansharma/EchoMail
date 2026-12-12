// The inbox and every mail place: list, swipes, selection, the dock, Places, and the sheets they open.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from 'convex/react'
import { List, ListDataSource, View, useSafeAreaInsets, type ListRenderers } from 'nitro-ui-renderer'
import { act, snoozeOptions, type Act } from '../actions'
import { api, type SyncRow } from '../api'
import { useToken } from '../backend'
import { clearEcho, echo, haptic } from '../feedback'
import { useNav, type CatchUpSet } from '../nav'
import { DOCKABLE, MAIL_PLACES, TOOLS, isTool, resetDock, setDockSlot, slotMeta, useDockSlots, type Slot } from '../places'
import { MailRow, type RowItem } from '../rows'
import { BOX_LABEL, selectThreads, threads, unreadIn, useThreadsVersion, type Box } from '../store'
import { useTheme } from '../theme'
import { Dock, EchoStrip, Icon, Press, Sheet, SheetRow, T, type DockItem } from '../ui'

type SheetKind = null | 'picker' | 'places' | 'snooze' | 'catchup' | 'menu' | 'dock' | 'bulkMore'
type Rows = { mail: RowItem }

const renderersFor = (handlers: { onOpen: (r: SyncRow) => void; onAct: (r: SyncRow, a: Act) => void; onSelect: (r: SyncRow) => void }): ListRenderers<Rows> => ({
  mail: ({ item }) => <MailRow item={item.data} onOpen={handlers.onOpen} onAct={handlers.onAct} onSelect={handlers.onSelect} />,
})

export function MainScreen() {
  const t = useTheme()
  const token = useToken()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const version = useThreadsVersion()
  const slots = useDockSlots()
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? []
  const [box, setBox] = useState<Box>('inbox')
  const [addressId, setAddressId] = useState<string | null>(null)
  const [sel, setSel] = useState<string[]>([])
  const [sheet, setSheet] = useState<SheetKind>(null)
  const [pending, setPending] = useState<string[]>([])
  const [dockSel, setDockSel] = useState<0 | 1>(0)

  const rows = useMemo(() => selectThreads({ box, addressId: box === 'inbox' ? addressId : null }), [version, box, addressId])
  const selMode = sel.length > 0
  const unread = rows.filter((r) => r.unread).length

  // Android Back: a sheet closes first, then a selection clears, then other places return to the inbox.
  useEffect(() => {
    nav.setOptions({
      onAndroidBackPress: sheet || selMode || box !== 'inbox' ? () => (sheet ? setSheet(null) : selMode ? setSel([]) : setBox('inbox')) : undefined,
    })
  }, [sheet, selMode, box])

  const onAct = (r: SyncRow, a: Act) => {
    if (a === 'snooze') {
      setPending([r.id])
      setSheet('snooze')
      return
    }
    void act(token, [r.id], a)
  }
  const onSelect = (r: SyncRow) => setSel((s) => (s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id]))
  const onOpen = (r: SyncRow) => {
    clearEcho()
    nav.push('Thread', { id: r.id })
  }

  const [source] = useState(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          mail: (a, b) => a.data.row === b.data.row && a.data.selMode === b.data.selMode && a.data.selected === b.data.selected && a.data.box === b.data.box,
        },
      }),
  )
  const [renderers, setRenderers] = useState(() => renderersFor({ onOpen, onAct, onSelect }))
  // Handlers close over the current place; refresh them when it changes.
  useEffect(() => setRenderers(renderersFor({ onOpen, onAct, onSelect })), [box, token])
  useEffect(() => {
    source.replaceData(
      rows.map((row) => ({ type: 'mail' as const, key: row.id, data: { row, box, selMode, selected: sel.includes(row.id) } })),
      true,
    )
  }, [rows, sel, box])

  const go = (s: Slot | 'inbox') => {
    setSheet(null)
    setSel([])
    clearEcho()
    if (s === 'search') return nav.push('Search')
    if (s !== 'inbox' && isTool(s)) return nav.push('Tool', { tool: s })
    setBox(s as Box)
  }

  const addressLabel = addressId ? (addresses.find((a) => a._id === addressId)?.address ?? 'Inbox') : 'All inboxes'
  const title = box === 'inbox' ? (addressId ? addressLabel.split('@')[0] + '@' : 'Inbox') : BOX_LABEL[box]

  const navItems: DockItem[] = [
    { icon: 'inbox', label: 'Inbox', active: box === 'inbox' && sheet !== 'places', dot: unreadIn('inbox') > 0, onPress: () => go('inbox') },
    ...slots.map((s) => ({ ...slotMeta(s), active: s === box && sheet !== 'places', onPress: () => go(s) })),
    { icon: sheet === 'places' || sheet === 'dock' ? 'close' : 'grid', label: 'Places', active: sheet === 'places' || sheet === 'dock', onPress: () => setSheet(sheet === 'places' || sheet === 'dock' ? null : 'places') },
  ]
  const bulk = (a: Act) => {
    const ids = sel
    setSel([])
    void act(token, ids, a)
  }
  const bulkItems: DockItem[] = [
    { icon: 'check', label: 'Done', onPress: () => bulk('done') },
    { icon: 'later', label: 'Reply later', onPress: () => bulk('later') },
    { icon: 'snooze', label: 'Snooze', onPress: () => (setPending(sel), setSheet('snooze')) },
    { icon: 'more', label: 'More', onPress: () => setSheet('bulkMore') },
  ]

  const startCatchUp = (set: CatchUpSet) => {
    setSheet(null)
    nav.push('CatchUp', { set })
  }
  const focus = () => {
    const first = selectThreads({ box: 'inbox' }).find((r) => r.unread) ?? selectThreads({ box: 'inbox' })[0]
    if (!first) return echo('Nothing to focus on', 'Inbox zero')
    nav.push('Thread', { id: first.id, focus: 'inbox' })
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <View layout={{ paddingTop: insets.top + 8 }}>
        {selMode ? (
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 14 }}>
            <Press onPress={() => setSel([])} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 22 }}>
              <Icon name="close" />
            </Press>
            <T size={24} weight="semibold">{`${sel.length} selected`}</T>
            <View layout={{ flex: 1 }} />
            <Press onPress={() => setSel(rows.map((r) => r.id))} layout={{ height: 40, paddingHorizontal: 14, justifyContent: 'center' }}>
              <T size={14} weight="medium" color={t.inkSoft}>All</T>
            </Press>
          </View>
        ) : (
          <View layout={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 16, paddingBottom: 10 }}>
            <Press onPress={box === 'inbox' ? () => setSheet('picker') : undefined} layout={{ gap: 2, flexShrink: 1 }}>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <T size={30} weight="semibold" lines={1}>{title}</T>
                {box === 'inbox' ? <Icon name="down" size={18} color={t.inkFaint} /> : null}
              </View>
              <T size={11.5} mono color={t.inkFaint}>{`${unread} unread · ${box === 'inbox' ? addressLabel : rows.length + ' threads'}`}</T>
            </Press>
            <View layout={{ flexDirection: 'row', height: 44, paddingHorizontal: 4, alignItems: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 22 }}>
              <Press onPress={focus} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}><Icon name="focus" /></Press>
              <Press onPress={() => setSheet('catchup')} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}><Icon name="stack" /></Press>
              <Press onPress={() => setSheet('menu')} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}><Icon name="more" /></Press>
            </View>
          </View>
        )}
      </View>

      {rows.length ? (
        <List dataSource={source} renderers={renderers} layout={{ flex: 1 }} contentPadding={{ bottom: insets.bottom + 140 }} />
      ) : (
        <Empty box={box} ready={threads.ready} />
      )}

      <EchoStrip />
      <Dock items={selMode ? bulkItems : navItems} circle="compose" onCircle={() => nav.push('Compose', { mode: 'new' })} />

      {sheet === 'picker' ? (
        <Sheet title="Show mail from" onClose={() => setSheet(null)}>
          <SheetRow icon="inbox" label="All inboxes" detail={String(unreadIn('inbox'))} selected={!addressId} onPress={() => (setAddressId(null), setSheet(null))} />
          {addresses.map((a) => (
            <SheetRow key={a._id} icon="at" label={a.address} detail={String(unreadIn('inbox', a._id))} selected={addressId === a._id} onPress={() => (setAddressId(a._id), setSheet(null))} />
          ))}
        </Sheet>
      ) : null}

      {sheet === 'places' ? <PlacesPanel box={box} onGo={go} onEditDock={() => setSheet('dock')} onClose={() => setSheet(null)} /> : null}

      {sheet === 'dock' ? (
        <Sheet title="Edit dock" onClose={() => setSheet(null)}>
          <T size={13} color={t.inkSoft} layout={{ paddingHorizontal: 14, paddingBottom: 12 }}>Inbox and Places stay. Pick a slot, then what goes in it.</T>
          <View layout={{ flexDirection: 'row', gap: 6, paddingHorizontal: 8, paddingBottom: 12 }}>
            {(['inbox', slots[0], slots[1], 'places'] as const).map((s, i) => {
              const fixed = i === 0 || i === 3
              const on = !fixed && dockSel === i - 1
              const meta = s === 'inbox' ? { icon: 'inbox' as const, label: 'Inbox' } : s === 'places' ? { icon: 'grid' as const, label: 'Places' } : slotMeta(s as Slot)
              return (
                <Press key={i} onPress={fixed ? undefined : () => (haptic('back'), setDockSel((i - 1) as 0 | 1))} layout={{ flex: 1, height: 62, alignItems: 'center', justifyContent: 'center', gap: 5, borderWidth: on ? 1.5 : 1 }} style={{ background: on ? t.lift : 0x00000000, borderColor: on ? t.ink : t.edge, cornerRadius: 20 }}>
                  <Icon name={meta.icon} color={fixed ? t.inkFaint : t.ink} />
                  <T size={10} mono color={t.inkFaint}>{fixed ? 'stays' : `slot ${i}`}</T>
                </Press>
              )
            })}
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 8 }}>
            {DOCKABLE.map((d) => (
              <Press key={d.slot} onPress={() => (haptic('back'), setDockSlot(dockSel, d.slot), setDockSel(dockSel === 0 ? 1 : 0))} layout={{ width: '31.5%', height: 46, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderWidth: 1 }} style={{ background: slots[dockSel] === d.slot ? t.lift : t.base, borderColor: t.line, cornerRadius: 14 }}>
                <Icon name={d.icon} size={16} />
                <T size={13} color={t.inkSoft} lines={1} layout={{ flex: 1 }}>{d.label}</T>
              </Press>
            ))}
          </View>
          <Press onPress={resetDock} layout={{ height: 44, paddingHorizontal: 14, justifyContent: 'center' }}>
            <T size={12.5} color={t.inkFaint}>Back to Reply later and Search</T>
          </Press>
        </Sheet>
      ) : null}

      {sheet === 'snooze' ? (
        <Sheet title="Snooze until" onClose={() => (setSheet(null), setPending([]))}>
          {snoozeOptions().map((o) => (
            <SheetRow key={o.label} label={o.label} detail={o.when} onPress={() => {
              const ids = pending
              setSheet(null)
              setPending([])
              setSel([])
              void act(token, ids, 'snooze', { until: o.at, untilLabel: o.when })
            }} />
          ))}
        </Sheet>
      ) : null}

      {sheet === 'catchup' ? (
        <Sheet title="Catch up on" onClose={() => setSheet(null)}>
          <T size={13} color={t.inkSoft} lineHeight={19} layout={{ paddingHorizontal: 14, paddingBottom: 10 }}>One email at a time. Right: done. Left: later, it stays unread. Up: snooze. Down: set aside. Tap to open.</T>
          <SheetRow icon="inbox" label="Unread" detail={String(selectThreads({ box: 'inbox' }).filter((r) => r.unread).length)} onPress={() => startCatchUp('unread')} />
          <SheetRow icon="stack" label="Everything in Inbox" detail={String(selectThreads({ box: 'inbox' }).length)} onPress={() => startCatchUp('all')} />
          <SheetRow icon="user" label="People" detail={String(selectThreads({ box: 'inbox' }).filter((r) => r.kind === 'person').length)} onPress={() => startCatchUp('people')} />
          <SheetRow icon="broadcast" label="Newsletters and updates" detail={String(selectThreads({ box: 'inbox' }).filter((r) => r.kind !== 'person').length)} onPress={() => startCatchUp('news')} />
          <SheetRow icon="later" label="Reply later" detail={String(selectThreads({ box: 'later' }).length)} onPress={() => startCatchUp('later')} />
        </Sheet>
      ) : null}

      {sheet === 'menu' ? (
        <Sheet onClose={() => setSheet(null)}>
          <SheetRow icon="check" label="Select" onPress={() => (setSheet(null), rows[0] && setSel([rows[0].id]))} />
          <SheetRow icon="mail" label="Mark all read" onPress={() => {
            setSheet(null)
            const ids = rows.filter((r) => r.unread).map((r) => r.id)
            if (ids.length) void act(token, ids, 'read')
          }} />
          <SheetRow icon="focus" label="Focus mode" onPress={() => (setSheet(null), focus())} />
          <SheetRow icon="stack" label="Catch up" onPress={() => setSheet('catchup')} />
        </Sheet>
      ) : null}

      {sheet === 'bulkMore' ? (
        <Sheet onClose={() => setSheet(null)}>
          <SheetRow icon="pin" label="Pin" onPress={() => (setSheet(null), bulk('pin'))} />
          <SheetRow icon="aside" label="Set aside" onPress={() => (setSheet(null), bulk('aside'))} />
          <SheetRow icon="unread" label="Mark unread" onPress={() => (setSheet(null), bulk('unread'))} />
          <SheetRow icon="spam" label="Mark as spam" onPress={() => (setSheet(null), bulk('spam'))} />
          <SheetRow icon="trash" label="Move to trash" onPress={() => (setSheet(null), bulk('trash'))} />
        </Sheet>
      ) : null}
    </View>
  )
}

/** The Places panel: a quiet lattice of mail places with counts, then the tools. */
function PlacesPanel({ box, onGo, onEditDock, onClose }: { box: Box; onGo: (s: Slot) => void; onEditDock: () => void; onClose: () => void }) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  useThreadsVersion()
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      <Press onPress={onClose} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: insets.bottom + 96 }} style={{ background: t.overlay }}>
        <View />
      </Press>
      <View layout={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 96, padding: 6, borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 28 }}>
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 1, overflow: 'hidden' }} style={{ background: t.line, cornerRadius: 22 }}>
          {MAIL_PLACES.map((p) => {
            const n = p.box === 'sent' || p.box === 'archive' || p.box === 'drafts' ? 0 : selectThreads({ box: p.box }).length
            return (
              <Press key={p.box} onPress={() => onGo(p.box)} layout={{ width: '33.2%', height: 72, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 11, justifyContent: 'space-between' }} style={{ background: box === p.box ? t.lift : t.raised }}>
                <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Icon name={p.icon} size={18} color={t.inkSoft} />
                  {n ? (
                    <View layout={{ minWidth: 20, height: 20, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', borderWidth: p.box === 'screener' ? 1 : 0 }} style={{ borderColor: t.inkFaint, cornerRadius: 10 }}>
                      <T size={11} mono>{String(n)}</T>
                    </View>
                  ) : null}
                </View>
                <T size={13.5} weight="medium">{p.label}</T>
              </Press>
            )
          })}
        </View>
        <T size={11} mono color={t.inkFaint} layout={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6 }}>Tools</T>
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 1, overflow: 'hidden' }} style={{ background: t.line, cornerRadius: 22 }}>
          {TOOLS.map((x) => (
            <Press key={x.tool} onPress={() => onGo(x.tool)} layout={{ width: '33.2%', height: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }} style={{ background: t.raised }}>
              <Icon name={x.icon} size={16} color={t.inkSoft} />
              <T size={13} color={t.inkSoft} lines={1}>{x.label}</T>
            </Press>
          ))}
        </View>
        <View layout={{ flexDirection: 'row', justifyContent: 'flex-end', height: 40, alignItems: 'center', paddingHorizontal: 12 }}>
          <Press onPress={onEditDock} layout={{ height: 40, justifyContent: 'center' }}>
            <T size={12.5} weight="medium" color={t.inkSoft}>Edit dock</T>
          </Press>
        </View>
      </View>
    </View>
  )
}

const EMPTY: Partial<Record<Box, [string, string]>> = {
  inbox: ['Inbox zero', 'Everything is done, later, aside or snoozed. Undo brings the last one back.'],
  later: ['Nothing waiting on you', 'Swipe left on a thread to answer it later. Replying clears it.'],
  aside: ['Nothing set aside', 'Keep tickets and confirmations here without marking them done.'],
  snoozed: ['Nothing snoozed', 'Snoozed threads come back to the inbox at the time you pick.'],
  screener: ['No new senders', 'First-time senders wait here when the Screener is on.'],
  pinned: ['Nothing pinned', 'Swipe far right on a thread to pin it.'],
  sent: ['Nothing sent yet', 'Mail you send from any address shows up here.'],
  archive: ['Nothing done yet', 'Threads you finish land here, searchable forever.'],
  spam: ['No spam', 'Suspicious mail lands here with its images off.'],
  trash: ['Trash is empty', 'Deleted mail waits here for 30 days.'],
  drafts: ['No drafts', 'Drafts open in the composer. The phone lists them in the next update.'],
}

function Empty({ box, ready }: { box: Box; ready: boolean }) {
  const t = useTheme()
  const [title, text] = ready ? (EMPTY[box] ?? ['Nothing here', '']) : ['Loading your mail', 'The first page comes in a moment.']
  return (
    <View layout={{ flex: 1, alignItems: 'center', paddingTop: 110, paddingHorizontal: 40, gap: 12 }}>
      <View layout={{ width: 120, height: 120, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 }} style={{ borderColor: t.line, cornerRadius: 60 }}>
        <View layout={{ width: 76, height: 76, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 }} style={{ borderColor: t.edge, cornerRadius: 38 }}>
          <View layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 }} style={{ borderColor: t.edge, cornerRadius: 20 }}>
            <View layout={{ width: 10, height: 10 }} style={{ background: t.ink, cornerRadius: 5 }} />
          </View>
        </View>
      </View>
      <T size={24} weight="semibold" align="center">{title}</T>
      <T size={14} color={t.inkSoft} align="center" lineHeight={21}>{text}</T>
    </View>
  )
}
