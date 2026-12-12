// EchoMail's phone kit: type, icons, category shapes, buttons, the dock, the echo strip and sheets.
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  AnimationCurve,
  Image,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  useSafeAreaInsets,
  type TextInputChange,
  type TextInputEdit,
  type ViewRef,
} from 'nitro-ui-renderer'
import circleGlyph from './assets/glyphs/circle.svg'
import dashedGlyph from './assets/glyphs/dashed.svg'
import diamondGlyph from './assets/glyphs/diamond.svg'
import squareGlyph from './assets/glyphs/square.svg'
import triangleGlyph from './assets/glyphs/triangle.svg'
import type { Kind } from './api'
import { useEcho } from './feedback'
import { icons, type IconName } from './icons'
import { fonts, useTheme, type Theme } from './theme'

type Weight = 'regular' | 'medium' | 'semibold'

export function T(props: {
  children?: string | string[]
  size?: number
  weight?: Weight
  mono?: boolean
  color?: number
  lines?: number
  align?: 'start' | 'center' | 'end'
  lineHeight?: number
  layout?: Record<string, unknown>
}) {
  const t = useTheme()
  const font = props.mono ? (props.weight === 'regular' || !props.weight ? fonts.mono : fonts.monoMedium) : fonts[props.weight ?? 'regular']
  const text = Array.isArray(props.children) ? props.children.join('') : (props.children ?? '')
  return (
    <Text
      font={font}
      fontSize={props.size ?? 15}
      color={props.color ?? t.ink}
      numberOfLines={props.lines ?? 0}
      ellipsizeMode="tail"
      textAlign={props.align}
      lineHeight={props.lineHeight}
      layout={props.layout}
    >
      {text}
    </Text>
  )
}

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color?: number }) {
  const t = useTheme()
  return <Image image={icons[name]} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: color ?? t.ink }} />
}

const GLYPH = { person: circleGlyph, newsletter: diamondGlyph, record: squareGlyph, update: triangleGlyph }

/** Shape is category: circle people, diamond newsletters, square records, triangle updates. Bright = unread. */
export function Glyph({ kind, on, dashed, size = 8 }: { kind: Kind; on: boolean; dashed?: boolean; size?: number }) {
  const t = useTheme()
  if (dashed) return <Image image={dashedGlyph} resizeMode="contain" layout={{ width: size + 3, height: size + 3 }} style={{ tintColor: t.inkSoft }} />
  return <Image image={GLYPH[kind] ?? circleGlyph} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: on ? t.ink : t.inkFaint, opacity: on ? 1 : 0.7 }} />
}

/** A tap recognizer that always calls the latest handler. */
export function useTap(fn: (() => void) | undefined) {
  const ref = useRef(fn)
  ref.current = fn
  return useMemo(() => {
    const g = new TapGestureRecognizer()
    g.onTap = () => ref.current?.()
    return g
  }, [])
}

export function Press({ onPress, children, layout, style, label }: { onPress?: () => void; children: ReactNode; layout?: Record<string, unknown>; style?: Record<string, unknown>; label?: string }) {
  const tap = useTap(onPress)
  void label
  return (
    <View layout={layout} style={style} gestureRecognizers={onPress ? [tap] : []}>
      {children}
    </View>
  )
}

/** Round secondary button: flat raised, one hairline (the premium pass on the canvas). */
export function RoundButton({ icon, onPress, size = 44 }: { icon: IconName; onPress?: () => void; size?: number }) {
  const t = useTheme()
  return (
    <Press onPress={onPress} layout={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', borderWidth: 1 }} style={{ background: t.raised, borderColor: t.line, cornerRadius: size / 2 }}>
      <Icon name={icon} size={20} />
    </Press>
  )
}

export function Button({ title, onPress, kind = 'primary', icon, disabled }: { title: string; onPress?: () => void; kind?: 'primary' | 'secondary' | 'ghost'; icon?: IconName; disabled?: boolean }) {
  const t = useTheme()
  const bg = kind === 'primary' ? t.primary : kind === 'secondary' ? t.raised : 0x00000000
  const fg = kind === 'primary' ? t.onPrimary : kind === 'secondary' ? t.ink : t.inkSoft
  return (
    <Press
      onPress={disabled ? undefined : onPress}
      layout={{ height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 20, borderWidth: kind === 'secondary' ? 1 : 0 }}
      style={{ background: bg, borderColor: t.line, cornerRadius: 26, opacity: disabled ? 0.45 : 1 }}
    >
      {icon ? <Icon name={icon} size={18} color={fg} /> : null}
      <T size={15} weight={kind === 'ghost' ? 'medium' : 'semibold'} color={fg}>
        {title}
      </T>
    </Press>
  )
}

/** A labelled field. Labels sit above fields, never as placeholders. */
export function Field(props: {
  label: string
  defaultValue?: string
  placeholder?: string
  secret?: boolean
  multiline?: boolean
  onChange: (text: string) => void
  error?: string | null
}) {
  const t = useTheme()
  const real = useRef(props.defaultValue ?? '')
  // NitroUI 0.6 has no secure text entry yet: the field shows dots and keeps the real text here.
  const maskEdit = (edit: TextInputEdit) => {
    const prev = edit.text
    const next = edit.proposedText
    let p = 0
    while (p < prev.length && p < next.length && prev[p] === next[p]) p++
    let s = 0
    while (s < prev.length - p && s < next.length - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++
    const inserted = next.slice(p, next.length - s)
    const removed = prev.length - p - s
    real.current = real.current.slice(0, p) + inserted + real.current.slice(p + removed)
    props.onChange(real.current)
    return '•'.repeat(real.current.length)
  }
  return (
    <View layout={{ gap: 7 }}>
      <T size={12.5} weight="medium" color={t.inkSoft}>
        {props.label}
      </T>
      <TextInput
        defaultValue={props.secret ? '•'.repeat((props.defaultValue ?? '').length) : props.defaultValue}
        placeholder={props.placeholder}
        multiline={props.multiline}
        onBeforeTextChange={props.secret ? maskEdit : undefined}
        onTextChanged={props.secret ? undefined : (c: TextInputChange) => props.onChange(c.text)}
        layout={{ minHeight: props.multiline ? 120 : 52, paddingHorizontal: 16, paddingVertical: 12, borderWidth: props.error ? 2 : 1 }}
        style={{ background: t.well, borderColor: props.error ? t.ink : t.edge, cornerRadius: 14 }}
      />
      {props.error ? (
        <T size={12.5} color={t.ink}>
          {props.error}
        </T>
      ) : null}
    </View>
  )
}

export type DockItem = { icon: IconName; label: string; active?: boolean; dot?: boolean; onPress: () => void }

/** The floating dock: four places (or the thread or bulk actions) and the circle, which always writes. */
export function Dock({ items, circle, onCircle }: { items: DockItem[]; circle?: IconName; onCircle?: () => void }) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View layout={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 16, flexDirection: 'row', gap: 10 }}>
      <View
        layout={{ flex: 1, height: 60, padding: 5, flexDirection: 'row', alignItems: 'center', gap: 2, borderWidth: 1 }}
        style={{ background: t.raised, borderColor: t.line, cornerRadius: 30, boxShadow: [{ offsetX: 0, offsetY: 14, blurRadius: 34, color: 0x00000073 }] }}
      >
        {items.map((it) => (
          <DockButton key={it.label} item={it} t={t} />
        ))}
      </View>
      {circle ? (
        <Press onPress={onCircle} layout={{ width: 60, height: 60, alignItems: 'center', justifyContent: 'center' }} style={{ background: t.primary, cornerRadius: 30 }}>
          <Icon name={circle} size={24} color={t.onPrimary} />
        </Press>
      ) : null}
    </View>
  )
}

function DockButton({ item, t }: { item: DockItem; t: Theme }) {
  return (
    <Press
      onPress={item.onPress}
      layout={{ flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: item.active ? 1 : 0 }}
      style={{ background: item.active ? t.key : 0x00000000, borderColor: t.edge, cornerRadius: 24 }}
    >
      <Icon name={item.icon} size={22} color={item.active ? t.ink : t.inkSoft} />
      {item.dot ? <View layout={{ position: 'absolute', top: 9, right: '30%', width: 7, height: 7 }} style={{ background: t.ink, cornerRadius: 4 }} /> : null}
    </Press>
  )
}

/** The echo: a strip that rises above the dock for 4 s. It never covers the dock. */
export function EchoStrip({ lift = 0 }: { lift?: number }) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const e = useEcho()
  const ref = useRef<ViewRef>(null)
  useEffect(() => {
    const v = ref.current
    if (!v || !e) return
    v.setTranslation(0, 8, 0)
    v.opacity = 0
    v.animate(0.18, AnimationCurve.EaseOut, () => {
      v.setTranslation(0, 0, 0)
      v.opacity = 1
    }).startAnimation()
  }, [e?.id])
  if (!e) return null
  return (
    <View
      ref={ref}
      layout={{ position: 'absolute', left: 16, right: 86, bottom: insets.bottom + 16 + 70 + lift, height: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 4, borderWidth: 1 }}
      style={{ background: t.raised, borderColor: t.line, cornerRadius: 22 }}
    >
      <View layout={{ width: 5, height: 5 }} style={{ background: t.ink, cornerRadius: 3 }} />
      <View layout={{ flex: 1, flexDirection: 'row', gap: 6 }}>
        <T size={13.5} weight="semibold" lines={1}>
          {e.text}
        </T>
        {e.sub ? (
          <T size={13.5} color={t.inkFaint} lines={1} layout={{ flexShrink: 1 }}>
            {e.sub}
          </T>
        ) : null}
      </View>
      {e.undo ? (
        <Press onPress={e.undo} layout={{ height: 36, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1 }} style={{ background: t.base, borderColor: t.line, cornerRadius: 18 }}>
          <Icon name="undo" size={15} />
          <T size={13} weight="semibold">
            Undo
          </T>
        </Press>
      ) : null}
    </View>
  )
}

/** A bottom sheet over a dim scrim. Tap outside to close; Android back closes it too (handled by the screen). */
export function Sheet({ onClose, children, title }: { onClose: () => void; children: ReactNode; title?: string }) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const ref = useRef<ViewRef>(null)
  const close = useTap(onClose)
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.setTranslation(0, 48, 0)
    v.opacity = 0
    v.animateSpring(0.3, 0.8, () => {
      v.setTranslation(0, 0, 0)
      v.opacity = 1
    }).startAnimation()
  }, [])
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} style={{ background: t.overlay }} gestureRecognizers={[close]} />
      <View
        ref={ref}
        layout={{ position: 'absolute', left: 8, right: 8, bottom: insets.bottom + 8, paddingTop: 8, paddingHorizontal: 8, paddingBottom: 14, borderWidth: 1 }}
        style={{ background: t.raised, borderColor: t.line, cornerRadius: 30 }}
      >
        <View layout={{ width: 36, height: 4, alignSelf: 'center', marginBottom: 10, marginTop: 4 }} style={{ background: t.edge, cornerRadius: 2 }} />
        {title ? (
          <T size={17} weight="semibold" layout={{ paddingHorizontal: 14, paddingBottom: 10 }}>
            {title}
          </T>
        ) : null}
        {children}
      </View>
    </View>
  )
}

export function SheetRow({ icon, label, detail, onPress, selected }: { icon?: IconName; label: string; detail?: string; onPress: () => void; selected?: boolean }) {
  const t = useTheme()
  return (
    <Press onPress={onPress} layout={{ height: 52, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14 }} style={{ background: selected ? t.lift : 0x00000000, cornerRadius: 16 }}>
      {icon ? <Icon name={icon} size={20} color={t.inkSoft} /> : null}
      <T size={15} lines={1} layout={{ flex: 1 }}>
        {label}
      </T>
      {detail ? (
        <T size={12} mono color={t.inkFaint}>
          {detail}
        </T>
      ) : null}
    </Press>
  )
}

/** Times are mono and short: 9:41, Tue, Dec 1. */
export function shortTime(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const n = new Date(now)
  if (d.toDateString() === n.toDateString()) return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  if (now - ms < 6 * 86_400_000) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getDate()}`
}

export function who(p: { name?: string; address: string } | undefined): string {
  if (!p) return '(unknown)'
  return p.name?.trim() || p.address.split('@')[0]
}
