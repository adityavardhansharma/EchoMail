// Triage actions: instant on screen, the same mutations as desktop, and an Undo in the echo.
import { api, type Folder, type SyncRow } from './api'
import { convex } from './backend'
import { clearEcho, echo, haptic } from './feedback'
import { threads } from './store'

export type Act = 'done' | 'later' | 'aside' | 'inbox' | 'trash' | 'spam' | 'pin' | 'unpin' | 'snooze' | 'read' | 'unread'

export const ACT_LABEL: Record<Act, string> = {
  done: 'Done',
  later: 'Reply later',
  aside: 'Set aside',
  inbox: 'Move to inbox',
  trash: 'Trash',
  spam: 'Spam',
  pin: 'Pin',
  unpin: 'Unpin',
  snooze: 'Snooze',
  read: 'Mark read',
  unread: 'Mark unread',
}

const PAST: Record<Act, string> = {
  done: 'Done',
  later: 'Moved to Reply later',
  aside: 'Set aside',
  inbox: 'Moved to the inbox',
  trash: 'Moved to trash',
  spam: 'Marked as spam',
  pin: 'Pinned',
  unpin: 'Unpinned',
  snooze: 'Snoozed',
  read: 'Marked read',
  unread: 'Marked unread',
}

const FOLDER: Partial<Record<Act, Folder>> = { done: 'archive', later: 'later', aside: 'aside', inbox: 'inbox', trash: 'trash' }

function describe(rows: SyncRow[]): string {
  if (rows.length !== 1) return `${rows.length} threads`
  const r = rows[0]
  const who = r.participants[0]?.name || r.participants[0]?.address || ''
  return who ? `${who} · ${r.subject}` : r.subject
}

/** Moves each thread back where it was, grouped by its old folder. */
async function putBack(token: string, before: SyncRow[]) {
  threads.restore(before)
  const byFolder = new Map<Folder, string[]>()
  for (const r of before) byFolder.set(r.folder, [...(byFolder.get(r.folder) ?? []), r.id])
  for (const [folder, ids] of byFolder) await convex.mutation(api.mail.move, { sessionToken: token, threadIds: ids, folder })
  const starred = before.filter((r) => r.starred).map((r) => r.id)
  const unstarred = before.filter((r) => !r.starred).map((r) => r.id)
  if (starred.length) await convex.mutation(api.mail.star, { sessionToken: token, threadIds: starred, starred: true })
  if (unstarred.length) await convex.mutation(api.mail.star, { sessionToken: token, threadIds: unstarred, starred: false })
  const unread = before.filter((r) => r.unread).map((r) => r.id)
  if (unread.length) await convex.mutation(api.mail.setUnread, { sessionToken: token, threadIds: unread, unread: true })
}

export type ActOptions = { until?: number; untilLabel?: string; silent?: boolean; echoSub?: string }

export async function act(token: string, ids: string[], what: Act, opts: ActOptions = {}) {
  const before = ids.map((id) => threads.get(id)).filter((r): r is SyncRow => !!r)
  if (!before.length) return
  const folder = FOLDER[what]
  threads.patch(ids, (r) => {
    if (folder) return { ...r, folder, unread: what === 'done' ? false : r.unread }
    if (what === 'snooze') return { ...r, folder: 'snoozed', snoozedUntil: opts.until ?? null }
    if (what === 'pin' || what === 'unpin') return { ...r, starred: what === 'pin' }
    if (what === 'read' || what === 'unread') return { ...r, unread: what === 'unread' }
    if (what === 'spam') return { ...r, folder: 'spam' }
    return r
  })
  if (!opts.silent) {
    haptic('confirm')
    const text = what === 'snooze' && opts.untilLabel ? `Snoozed until ${opts.untilLabel}` : PAST[what]
    echo(text, opts.echoSub ?? describe(before), () => {
      clearEcho()
      void putBack(token, before).then(() => echo('Put back', describe(before)))
    })
  }
  try {
    const s = { sessionToken: token, threadIds: ids }
    if (folder) {
      if (what === 'done') await convex.mutation(api.mail.setUnread, { ...s, unread: false })
      await convex.mutation(api.mail.move, { ...s, folder })
    } else if (what === 'snooze') await convex.mutation(api.mail.snooze, { ...s, until: opts.until ?? Date.now() + 3600_000 })
    else if (what === 'pin' || what === 'unpin') await convex.mutation(api.mail.star, { ...s, starred: what === 'pin' })
    else if (what === 'read' || what === 'unread') await convex.mutation(api.mail.setUnread, { ...s, unread: what === 'unread' })
    else if (what === 'spam') await convex.mutation(api.mail.move, { ...s, folder: 'spam' })
  } catch (err) {
    threads.restore(before)
    haptic('reject')
    echo('That didn’t go through', err instanceof Error ? err.message.slice(0, 80) : 'Try again')
  }
}

/** Snooze presets that follow the clock: after 17:00 "Later today" becomes "This evening". */
export function snoozeOptions(now = new Date()): { label: string; at: number; when: string }[] {
  const at = (d: Date, h: number) => {
    const x = new Date(d)
    x.setHours(h, 0, 0, 0)
    return x
  }
  const day = (n: number) => {
    const x = new Date(now)
    x.setDate(x.getDate() + n)
    return x
  }
  const fmt = (d: Date) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:00`
  const out: { label: string; at: number; when: string }[] = []
  const hour = now.getHours()
  if (hour < 17) out.push({ label: 'Later today', at: at(now, 18).getTime(), when: 'Today 18:00' })
  else if (hour < 20) out.push({ label: 'This evening', at: at(now, 20).getTime(), when: 'Today 20:00' })
  const tomorrow = at(day(1), 8)
  out.push({ label: 'Tomorrow morning', at: tomorrow.getTime(), when: fmt(tomorrow) })
  const toSat = (6 - now.getDay() + 7) % 7 || 7
  const sat = at(day(toSat), 9)
  out.push({ label: 'This weekend', at: sat.getTime(), when: fmt(sat) })
  const toMon = (1 - now.getDay() + 7) % 7 || 7
  const mon = at(day(toMon), 8)
  out.push({ label: 'Next week', at: mon.getTime(), when: fmt(mon) })
  return out
}
