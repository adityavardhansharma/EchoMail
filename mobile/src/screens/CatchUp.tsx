// Catch up: one email per card. Right: done. Left: later (stays unread in the inbox). Up: snooze, with times on
// the card. Down: set aside. Tap: open the thread. The dock becomes Later · Aside · Snooze · Done; the circle replies.
import { useMemo, useRef, useState } from 'react'
import {
  AnimationCurve,
  GestureRecognizerState,
  PanGestureRecognizer,
  TapGestureRecognizer,
  View,
  useSafeAreaInsets,
  type ViewRef,
} from 'nitro-ui-renderer'
import { act, snoozeOptions } from '../actions'
import type { SyncRow } from '../api'
import { useToken } from '../backend'
import { echo, haptic } from '../feedback'
import type { IconName } from '../icons'
import { useNav, useParams, type CatchUpSet } from '../nav'
import { selectThreads, threads, useThreadsVersion } from '../store'
import { useTheme } from '../theme'
import { Dock, EchoStrip, Glyph, Icon, Press, RoundButton, T, shortTime, who } from '../ui'

type Dir = 'right' | 'left' | 'up' | 'down'
const STAMP: Record<Dir, { label: string; icon: IconName }> = {
  right: { label: 'Done', icon: 'check' },
  left: { label: 'Later', icon: 'later' },
  up: { label: 'Snooze', icon: 'snooze' },
  down: { label: 'Set aside', icon: 'aside' },
}
const SET_LABEL: Record<CatchUpSet, string> = { unread: 'Unread', all: 'Everything in Inbox', people: 'People', news: 'Newsletters and updates', later: 'Reply later' }

function pick(set: CatchUpSet): string[] {
  const inbox = selectThreads({ box: 'inbox' })
  const rows = set === 'later' ? selectThreads({ box: 'later' }) : set === 'unread' ? inbox.filter((r) => r.unread) : set === 'people' ? inbox.filter((r) => r.kind === 'person') : set === 'news' ? inbox.filter((r) => r.kind !== 'person') : inbox
  return rows.map((r) => r.id)
}

export function CatchUpScreen() {
  const t = useTheme()
  const token = useToken()
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const { set } = useParams<'CatchUp'>()
  useThreadsVersion()
  const [ids] = useState(() => pick(set))
  const [idx, setIdx] = useState(0)
  const [tally, setTally] = useState({ done: 0, later: 0, snooze: 0, aside: 0 })
  const [stamp, setStamp] = useState<{ dir: Dir; armed: boolean } | null>(null)
  const [snoozing, setSnoozing] = useState(false)
  const card = useRef<ViewRef>(null)
  const current: SyncRow | undefined = ids[idx] ? threads.get(ids[idx]) : undefined
  const latest = useRef({ current, idx, snoozing })
  latest.current = { current, idx, snoozing }

  const next = (key: keyof typeof tally, apply: () => void, label: string) => {
    const at = latest.current.idx
    const row = latest.current.current
    apply()
    setTally((x) => ({ ...x, [key]: x[key] + 1 }))
    setSnoozing(false)
    setIdx(at + 1)
    card.current?.setTranslation(0, 0, 0)
    card.current?.setRotation(0)
    echo(label, `${row ? who(row.participants[0]) : ''} · ${at + 1} of ${ids.length}`, () => {
      setIdx(at)
      setTally((x) => ({ ...x, [key]: Math.max(0, x[key] - 1) }))
      if (row && key !== 'later') void act(token, [row.id], 'inbox', { silent: true })
      echo('The card is back on top')
    })
  }
  const doDone = () => current && next('done', () => void act(token, [current.id], 'done', { silent: true }), 'Done')
  const doLater = () => current && next('later', () => undefined, 'Left unread in Inbox')
  const doAside = () => current && next('aside', () => void act(token, [current.id], 'aside', { silent: true }), 'Set aside')
  const doSnooze = (o: { at: number; when: string }) => current && next('snooze', () => void act(token, [current.id], 'snooze', { silent: true, until: o.at }), `Snoozed until ${o.when}`)
  const actions = useRef({ doDone, doLater, doAside })
  actions.current = { doDone, doLater, doAside }

  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer()
    let axis: 'x' | 'y' | null = null
    let armed = false
    let dir: Dir | null = null
    pan.onPan = (rec, view) => {
      const v = card.current
      if (!v || latest.current.snoozing) return
      const p = rec.translation(view)
      const st = rec.state
      if (st === GestureRecognizerState.Began) {
        axis = null
        armed = false
        dir = null
      }
      if (!axis && (Math.abs(p.x) > 8 || Math.abs(p.y) > 8)) axis = Math.abs(p.x) > Math.abs(p.y) ? 'x' : 'y'
      if (!axis) return
      const d: Dir = axis === 'x' ? (p.x > 0 ? 'right' : 'left') : p.y < 0 ? 'up' : 'down'
      const dist = axis === 'x' ? Math.abs(p.x) : Math.abs(p.y)
      const isArmed = dist >= (axis === 'x' ? 110 : 100)
      if (st === GestureRecognizerState.Began || st === GestureRecognizerState.Changed) {
        if (isArmed !== armed || (isArmed && d !== dir)) {
          haptic(!isArmed ? 'deactivate' : d === 'right' ? 'tick' : d === 'left' ? 'low' : d === 'up' ? 'tick2' : 'low2')
          setStamp({ dir: d, armed: isArmed })
        } else if (d !== dir) setStamp({ dir: d, armed: isArmed })
        armed = isArmed
        dir = d
        const x = axis === 'x' ? p.x : p.x * 0.25
        const y = axis === 'y' ? p.y : p.y * 0.25
        v.setTranslation(x, y, 0)
        v.setRotation(x / 22)
        return
      }
      setStamp(null)
      const back = () =>
        v.animateSpring(0.28, 0.9, () => {
          v.setTranslation(0, 0, 0)
          v.setRotation(0)
        }).startAnimation()
      if (st !== GestureRecognizerState.Ended || !armed || !dir) return back()
      if (dir === 'up') {
        back()
        setSnoozing(true)
        return
      }
      const to = dir === 'right' ? { x: 520, y: p.y } : dir === 'left' ? { x: -520, y: p.y } : { x: p.x, y: 900 }
      const run = dir === 'right' ? actions.current.doDone : dir === 'left' ? actions.current.doLater : actions.current.doAside
      v.animate(0.19, AnimationCurve.EaseIn, () => v.setTranslation(to.x, to.y, 0)).startAnimation()
      setTimeout(run, 180)
    }
    const tap = new TapGestureRecognizer()
    tap.onTap = () => {
      const c = latest.current.current
      if (c && !latest.current.snoozing) nav.push('Thread', { id: c.id })
    }
    return [pan, tap]
  }, [])

  const end = idx >= ids.length
  const stampSide = stamp ? (stamp.dir === 'right' ? { top: 18, left: 18 } : stamp.dir === 'left' ? { top: 18, right: 18 } : stamp.dir === 'up' ? { bottom: 18, left: 18 } : { top: 18, left: 18 }) : {}

  return (
    <View layout={{ flex: 1 }} style={{ background: t.base }}>
      <View layout={{ paddingTop: insets.top + 6, paddingHorizontal: 16, paddingBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <RoundButton icon="close" onPress={() => nav.goBack()} />
        <View layout={{ flex: 1, gap: 2 }}>
          <T size={17} weight="semibold">Catch up</T>
          <T size={11.5} mono color={t.inkFaint}>{`${Math.min(idx + 1, ids.length)} of ${ids.length} · ${SET_LABEL[set]}`}</T>
        </View>
      </View>
      <View layout={{ marginHorizontal: 20, height: 2 }} style={{ background: t.line, cornerRadius: 1 }}>
        <View layout={{ height: 2, width: `${ids.length ? Math.round((idx / ids.length) * 100) : 100}%` }} style={{ background: t.ink, cornerRadius: 1 }} />
      </View>

      {!end && current ? (
        <View layout={{ flex: 1, marginTop: 18, marginHorizontal: 16, marginBottom: insets.bottom + 150 }}>
          {idx + 1 < ids.length ? <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 28, opacity: 0.55, translateY: 14, scale: 0.94 }} /> : null}
          <View ref={card} gestureRecognizers={gestures} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, padding: 20, gap: 10, borderWidth: 1, overflow: 'hidden' }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 28 }}>
            {stamp ? (
              <View layout={{ position: 'absolute', ...stampSide, height: 36, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: stamp.armed ? 0 : 1 }} style={{ background: stamp.armed ? t.ink : t.lift, borderColor: t.edge, cornerRadius: 18 }}>
                <Icon name={STAMP[stamp.dir].icon} size={18} color={stamp.armed ? t.onPrimary : t.inkSoft} />
                <T size={14} weight="semibold" color={stamp.armed ? t.onPrimary : t.inkSoft}>{STAMP[stamp.dir].label}</T>
              </View>
            ) : null}
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Glyph kind={current.kind} on size={9} />
              <T size={16} weight="semibold" lines={1} layout={{ flex: 1 }}>{who(current.participants[0])}</T>
              <T size={12} mono color={t.inkFaint}>{shortTime(current.lastMessageAt)}</T>
            </View>
            <T size={11.5} mono color={t.inkFaint}>{current.messageCount > 1 ? `${current.messageCount} messages` : '1 message'}</T>
            <T size={22} weight="semibold" lineHeight={28} layout={{ paddingTop: 8 }}>{current.subject || '(no subject)'}</T>
            <T size={15} lineHeight={24} color={t.ink} lines={9} layout={{ flex: 1, paddingTop: 4 }}>{current.snippet}</T>
            {current.attachmentCount ? (
              <View layout={{ flexDirection: 'row', height: 30, paddingHorizontal: 12, alignSelf: 'flex-start', alignItems: 'center', gap: 6, borderWidth: 1 }} style={{ borderColor: t.line, cornerRadius: 15 }}>
                <Icon name="attach" size={14} color={t.inkSoft} />
                <T size={12} mono color={t.inkSoft}>{`${current.attachmentCount} attachment${current.attachmentCount > 1 ? 's' : ''}`}</T>
              </View>
            ) : null}
            <T size={11} mono color={t.inkFaint} align="center">Tap to open the thread</T>
          </View>
          {snoozing ? (
            <View layout={{ position: 'absolute', left: 10, right: 10, bottom: 10, padding: 12, gap: 10, borderWidth: 1 }} style={{ background: t.base, borderColor: t.line, cornerRadius: 22 }}>
              <T size={11.5} mono color={t.inkFaint}>Snooze until</T>
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {snoozeOptions().map((o) => (
                  <Press key={o.label} onPress={() => doSnooze(o)} layout={{ width: '48.5%', height: 52, justifyContent: 'center', paddingHorizontal: 14, gap: 2, borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 16 }}>
                    <T size={13.5} weight="medium">{o.label}</T>
                    <T size={11} mono color={t.inkFaint}>{o.when}</T>
                  </Press>
                ))}
              </View>
              <Press onPress={() => setSnoozing(false)} layout={{ height: 36, alignItems: 'center', justifyContent: 'center' }}>
                <T size={13} color={t.inkSoft}>Not now</T>
              </Press>
            </View>
          ) : null}
        </View>
      ) : (
        <View layout={{ flex: 1, alignItems: 'center', paddingTop: 70, paddingHorizontal: 32, gap: 14 }}>
          <T size={26} weight="semibold">All caught up</T>
          <T size={14} color={t.inkSoft} align="center">{`${ids.length} emails from ${SET_LABEL[set]}, one at a time.`}</T>
          <View layout={{ flexDirection: 'row', gap: 1, alignSelf: 'stretch', overflow: 'hidden', marginTop: 8 }} style={{ background: t.line, cornerRadius: 18 }}>
            {(['done', 'later', 'snooze', 'aside'] as const).map((k) => (
              <View key={k} layout={{ flex: 1, paddingVertical: 14, gap: 4, alignItems: 'center' }} style={{ background: t.raised }}>
                <T size={22} mono weight="medium">{String(tally[k])}</T>
                <T size={12} color={t.inkSoft}>{k === 'snooze' ? 'Snoozed' : k === 'aside' ? 'Aside' : k === 'done' ? 'Done' : 'Later'}</T>
              </View>
            ))}
          </View>
          <Press onPress={() => nav.goBack()} layout={{ marginTop: 10, height: 48, paddingHorizontal: 22, justifyContent: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: 24 }}>
            <T size={14} weight="semibold">Back to the inbox</T>
          </Press>
        </View>
      )}

      <EchoStrip />
      {!end && current ? (
        <Dock
          items={[
            { icon: 'later', label: 'Later', onPress: doLater },
            { icon: 'aside', label: 'Set aside', onPress: doAside },
            { icon: 'snooze', label: 'Snooze', onPress: () => setSnoozing(true) },
            { icon: 'check', label: 'Done', onPress: doDone },
          ]}
          circle="reply"
          onCircle={() => nav.push('Compose', { mode: 'new', to: current.participants[0]?.address, subject: `Re: ${current.subject}` })}
        />
      ) : null}
    </View>
  )
}
