// A mail row with the swipe grammar from the design canvas: 90 dp commits the short action, 200 dp the far one,
// past 200 the row follows at half speed. Count is the lane (one or two pulses), texture is the side (click on
// the right, low tick on the left), and pulling back under the line gives a faint "cancelled" tick.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AnimationCurve,
  GestureRecognizerState,
  LongPressGestureRecognizer,
  PanGestureRecognizer,
  TapGestureRecognizer,
  View,
  type ViewRef,
} from 'nitro-ui-renderer'
import type { Act } from './actions'
import { ACT_LABEL } from './actions'
import type { SyncRow } from './api'
import { haptic } from './feedback'
import type { IconName } from './icons'
import type { Box } from './store'
import { useTheme } from './theme'
import { Glyph, Icon, T, shortTime, who } from './ui'

export const ROW_HEIGHT = 84
const SHORT = 90
const FAR = 200

/** What each lane does in each place (canvas: Gesture grammar › Swipes per place). */
export const SWIPES: Partial<Record<Box, [Act, Act, Act, Act]>> & { other: [Act, Act, Act, Act] } = {
  inbox: ['done', 'pin', 'later', 'snooze'],
  later: ['done', 'pin', 'aside', 'snooze'],
  aside: ['done', 'pin', 'inbox', 'snooze'],
  pinned: ['done', 'unpin', 'later', 'snooze'],
  snoozed: ['inbox', 'inbox', 'snooze', 'snooze'],
  screener: ['inbox', 'inbox', 'spam', 'spam'],
  archive: ['inbox', 'inbox', 'trash', 'trash'],
  spam: ['inbox', 'inbox', 'trash', 'trash'],
  trash: ['inbox', 'inbox', 'trash', 'trash'],
  other: ['done', 'pin', 'later', 'snooze'],
}

const ICON: Record<Act, IconName> = {
  done: 'check',
  later: 'later',
  aside: 'aside',
  inbox: 'inbox',
  trash: 'trash',
  spam: 'spam',
  pin: 'pin',
  unpin: 'pin',
  snooze: 'snooze',
  read: 'mail',
  unread: 'unread',
}

export type RowItem = { row: SyncRow; box: Box; selMode: boolean; selected: boolean }

type Lane = { side: 'r' | 'l'; lane: 0 | 1 | 2 }

export function MailRow({ item, onOpen, onAct, onSelect }: { item: RowItem; onOpen: (r: SyncRow) => void; onAct: (r: SyncRow, a: Act) => void; onSelect: (r: SyncRow) => void }) {
  const t = useTheme()
  const { row, box, selMode, selected } = item
  const fg = useRef<ViewRef>(null)
  const [lane, setLane] = useState<Lane>({ side: 'r', lane: 0 })
  const g = useRef({ lane: 0 as 0 | 1 | 2, side: 'r' as 'r' | 'l', max: 0 })
  const latest = useRef({ row, box, selMode, onOpen, onAct, onSelect })
  latest.current = { row, box, selMode, onOpen, onAct, onSelect }
  const map = SWIPES[box] ?? SWIPES.other

  // A recycled cell can arrive here mid-flight from another thread: put it back in place.
  useEffect(() => {
    fg.current?.setTranslation(0, 0, 0)
    g.current = { lane: 0, side: 'r', max: 0 }
    setLane({ side: 'r', lane: 0 })
  }, [row.id])

  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer()
    pan.gestureRecognizerShouldBegin = (rec, view) => {
      const p = rec.translation(view)
      return !latest.current.selMode && Math.abs(p.x) > Math.abs(p.y) * 1.5
    }
    pan.onPan = (rec, view) => {
      const v = fg.current
      if (!v) return
      const st = rec.state
      const dx = rec.translation(view).x
      const ax = Math.abs(dx)
      if (st === GestureRecognizerState.Began) g.current = { lane: 0, side: 'r', max: 0 }
      if (st === GestureRecognizerState.Began || st === GestureRecognizerState.Changed) {
        const nextLane = (ax >= FAR ? 2 : ax >= SHORT ? 1 : 0) as 0 | 1 | 2
        const side = dx >= 0 ? 'r' : 'l'
        const prev = g.current
        if (nextLane !== prev.lane || (nextLane > 0 && side !== prev.side)) {
          if (nextLane === 0) haptic('deactivate')
          else if (nextLane === 1 && prev.lane === 2 && side === prev.side) haptic('back')
          else haptic(side === 'r' ? (nextLane === 2 ? 'tick2' : 'tick') : nextLane === 2 ? 'low2' : 'low')
          g.current = { lane: nextLane, side, max: Math.max(prev.max, nextLane) }
          setLane({ side, lane: nextLane })
        } else if (side !== prev.side) {
          g.current = { ...prev, side }
          setLane({ side, lane: nextLane })
        }
        const x = ax > FAR ? Math.sign(dx) * (FAR + (ax - FAR) * 0.5) : dx
        v.setTranslation(Math.max(-320, Math.min(320, x)), 0, 0)
        return
      }
      if (st !== GestureRecognizerState.Ended && st !== GestureRecognizerState.Cancelled) return
      const vel = rec.velocity(view).x
      const flick = st === GestureRecognizerState.Ended && ax >= 40 && Math.abs(vel) > 1000 && Math.sign(vel) === Math.sign(dx)
      const finalLane = st === GestureRecognizerState.Cancelled ? 0 : g.current.lane || (flick ? 1 : 0)
      const right = dx > 0
      const springBack = () =>
        v.animateSpring(0.28, 0.9, () => v.setTranslation(0, 0, 0)).startAnimation()
      setLane({ side: right ? 'r' : 'l', lane: 0 })
      if (!finalLane) {
        springBack()
        return
      }
      const m = SWIPES[latest.current.box] ?? SWIPES.other
      const a = right ? (finalLane === 2 ? m[1] : m[0]) : finalLane === 2 ? m[3] : m[2]
      const stays = a === 'pin' || a === 'unpin' || a === 'snooze'
      if (stays) {
        springBack()
        latest.current.onAct(latest.current.row, a)
        return
      }
      v.animate(0.18, AnimationCurve.EaseIn, () => v.setTranslation(right ? 480 : -480, 0, 0)).startAnimation()
      setTimeout(() => latest.current.onAct(latest.current.row, a), 170)
    }
    const tap = new TapGestureRecognizer()
    tap.onTap = () => {
      const l = latest.current
      if (l.selMode) l.onSelect(l.row)
      else l.onOpen(l.row)
    }
    const hold = new LongPressGestureRecognizer()
    hold.minimumPressDuration = 0.4
    hold.onLongPress = ({ state }) => {
      if (state !== GestureRecognizerState.Began) return
      haptic('longpress')
      latest.current.onSelect(latest.current.row)
    }
    return [pan, tap, hold]
  }, [])

  const height = row.highlight ? 104 : ROW_HEIGHT
  const actNow = lane.side === 'r' ? (lane.lane === 2 ? map[1] : map[0]) : lane.lane === 2 ? map[3] : map[2]
  const nextLabel = lane.side === 'r' ? ACT_LABEL[map[1]] : ACT_LABEL[map[3]]
  const far = lane.lane === 2
  const from = row.participants.slice(0, 3).map(who).join(', ') || '(unknown)'
  const dashed = row.folder === 'screener'
  const unread = row.unread

  return (
    <View layout={{ height, width: '100%' }} gestureRecognizers={gestures}>
      <View
        layout={{ position: 'absolute', top: 2, bottom: 2, left: 8, right: 8, flexDirection: lane.side === 'r' ? 'row' : 'row-reverse', alignItems: 'center', gap: 12, paddingHorizontal: 18 }}
        style={{ background: t.lift, cornerRadius: 14 }}
      >
        <View layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }} style={{ background: far ? t.ink : t.key, borderColor: t.edge, cornerRadius: 20, scale: lane.lane ? 1.12 : 1 }}>
          <Icon name={ICON[actNow]} size={20} color={far ? t.onPrimary : t.ink} />
        </View>
        <View layout={{ gap: 2, alignItems: lane.side === 'r' ? 'flex-start' : 'flex-end' }}>
          <T size={14} weight="semibold">
            {ACT_LABEL[actNow]}
          </T>
          <T size={11} mono color={t.inkFaint}>
            {lane.lane === 0 ? 'keep going' : lane.lane === 1 ? `release, or further for ${nextLabel}` : 'release'}
          </T>
          <View layout={{ flexDirection: 'row', gap: 4, paddingTop: 3 }}>
            <View layout={{ width: 5, height: 5, borderWidth: 1 }} style={{ borderColor: t.inkSoft, background: lane.lane >= 1 ? t.ink : 0x00000000, cornerRadius: 3 }} />
            <View layout={{ width: 5, height: 5, borderWidth: 1 }} style={{ borderColor: t.inkSoft, background: lane.lane === 2 ? t.ink : 0x00000000, cornerRadius: 3 }} />
          </View>
        </View>
      </View>
      <View
        ref={fg}
        layout={{ position: 'absolute', top: 2, bottom: 2, left: 8, right: 8, flexDirection: 'row', gap: 14, paddingVertical: 10, paddingHorizontal: 12 }}
        style={{ background: selected ? t.lift : t.base, cornerRadius: 14 }}
      >
        <View layout={{ width: 18, alignItems: 'center', paddingTop: 6 }}>
          {selMode ? (
            <View layout={{ width: 20, height: 20, marginTop: -4, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 }} style={{ borderColor: selected ? t.ink : t.edge, background: selected ? t.ink : 0x00000000, cornerRadius: 10 }}>
              {selected ? <Icon name="check" size={14} color={t.onPrimary} /> : null}
            </View>
          ) : (
            <Glyph kind={row.kind} on={unread} dashed={dashed} />
          )}
        </View>
        <View layout={{ flex: 1, gap: 3 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <T size={15} weight={unread ? 'semibold' : 'medium'} color={unread ? t.ink : t.inkSoft} lines={1} layout={{ flexShrink: 1 }}>
              {from}
            </T>
            {row.messageCount > 1 ? (
              <T size={11.5} mono color={t.inkFaint}>
                {String(row.messageCount)}
              </T>
            ) : null}
            <View layout={{ flex: 1 }} />
            {row.starred ? <Icon name="pin" size={14} color={t.inkFaint} /> : null}
            {row.attachmentCount > 0 ? <Icon name="attach" size={14} color={t.inkFaint} /> : null}
            <T size={11.5} mono color={unread ? t.inkSoft : t.inkFaint}>
              {shortTime(box === 'sent' ? row.sentAt || row.lastMessageAt : row.lastMessageAt)}
            </T>
          </View>
          <T size={14} weight={unread ? 'medium' : 'regular'} color={unread ? t.ink : t.inkSoft} lines={1}>
            {row.subject || '(no subject)'}
          </T>
          {row.highlight ? (
            <View layout={{ flexDirection: 'row', paddingTop: 4 }}>
              <View layout={{ height: 24, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1 }} style={{ background: selected ? t.raised : t.lift, borderColor: t.line, cornerRadius: 12 }}>
                <Glyph kind="record" on size={6} />
                <T size={11} mono color={t.inkSoft} lines={1}>
                  {row.highlight.label ?? row.highlight.title ?? 'Booking'}
                </T>
              </View>
            </View>
          ) : (
            <T size={13} color={t.inkFaint} lines={1}>
              {row.snippet}
            </T>
          )}
        </View>
      </View>
    </View>
  )
}
