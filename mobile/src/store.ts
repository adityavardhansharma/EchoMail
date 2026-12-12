// The phone's thread store, the same design as the desktop's (src/renderer/src/lib/syncStore.tsx):
// draw from the copy kept on the phone, then a first page from the server, then one small subscription to the
// change log after the last sequence number. Lists for every place are computed here, never subscribed one by one.
// Actions change rows here at once; the server's own change for that thread replaces it moments later.
import { useSyncExternalStore } from 'react'
import { api, type Folder, type SyncRow } from './api'
import { convex } from './backend'
import { storage } from './storage'

const FIRST_PAGE = 200
const KEEP_ON_PHONE = 400
const STORE_KEY = 'threads-v1'

type Persisted = { head: number; rows: SyncRow[] }

class ThreadStore {
  private rows = new Map<string, SyncRow>()
  private listeners = new Set<() => void>()
  private unwatch: (() => void) | null = null
  private token: string | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  head = 0
  ready = false
  version = 0

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  getVersion = () => this.version

  private emit() {
    this.version++
    for (const fn of this.listeners) fn()
    this.scheduleSave()
  }

  async start(token: string) {
    if (this.token === token) return
    this.stop()
    this.token = token
    const kept = storage.getJson<Persisted>(STORE_KEY)
    if (kept?.rows?.length) {
      this.rows = new Map(kept.rows.map((r) => [r.id, r]))
      this.head = kept.head
      this.ready = true
      this.emit()
    }
    await this.loadFirstPage()
  }

  stop() {
    this.unwatch?.()
    this.unwatch = null
    this.token = null
  }

  /** Signing out forgets everything held for that account. */
  clear() {
    this.stop()
    this.rows.clear()
    this.head = 0
    this.ready = false
    storage.remove(STORE_KEY)
    this.emit()
  }

  private async loadFirstPage() {
    const token = this.token
    if (!token) return
    const res = await convex.query(api.sync.snapshot, { sessionToken: token, paginationOpts: { numItems: FIRST_PAGE, cursor: null } })
    if (token !== this.token) return
    this.rows = new Map(res.page.map((r) => [r.id, r]))
    this.head = res.head
    this.ready = true
    this.emit()
    this.watch()
  }

  private watch() {
    const token = this.token
    if (!token) return
    this.unwatch?.()
    const w = convex.watchQuery(api.sync.changes, { sessionToken: token, after: this.head })
    this.unwatch = w.onUpdate(() => {
      const res = w.localQueryResult()
      if (!res || token !== this.token) return
      if (res.reset) {
        void this.loadFirstPage()
        return
      }
      if (!res.changes.length && res.head === this.head) return
      for (const c of res.changes) {
        if (c.row) this.rows.set(c.id, c.row)
        else this.rows.delete(c.id)
      }
      this.head = res.head
      this.emit()
      // Follow the log: watch from the new head.
      this.watch()
    })
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      if (!this.token) return
      const rows = [...this.rows.values()].sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, KEEP_ON_PHONE)
      storage.setJson(STORE_KEY, { head: this.head, rows } satisfies Persisted)
    }, 1500)
  }

  get(id: string) {
    return this.rows.get(id)
  }

  /** Optimistic edit: shows at once, the server's change replaces it. */
  patch(ids: string[], edit: (r: SyncRow) => SyncRow) {
    for (const id of ids) {
      const r = this.rows.get(id)
      if (r) this.rows.set(id, edit(r))
    }
    this.emit()
  }

  restore(rows: SyncRow[]) {
    for (const r of rows) this.rows.set(r.id, r)
    this.emit()
  }

  all(): SyncRow[] {
    return [...this.rows.values()]
  }
}

export const threads = new ThreadStore()

export type Box = Folder | 'pinned' | 'sent' | 'drafts'

export const BOX_LABEL: Record<Box, string> = {
  inbox: 'Inbox',
  later: 'Reply later',
  aside: 'Set aside',
  snoozed: 'Snoozed',
  screener: 'Screener',
  pinned: 'Pinned',
  sent: 'Sent',
  archive: 'Done',
  spam: 'Spam',
  trash: 'Trash',
  drafts: 'Drafts',
}

export type ListFilter = { box: Box; addressId?: string | null }

export function selectThreads(f: ListFilter): SyncRow[] {
  const rows = threads.all().filter((r) => {
    if (f.box === 'pinned') return r.starred && r.folder !== 'trash' && r.folder !== 'spam'
    if (f.box === 'sent') return r.sentAt > 0 && r.folder !== 'trash'
    if (f.box === 'drafts') return false
    if (r.folder !== f.box) return false
    if (f.box === 'inbox' && r.hidden) return false
    if (f.addressId && r.addressId !== f.addressId) return false
    return true
  })
  const key = f.box === 'sent' ? (r: SyncRow) => r.sentAt : (r: SyncRow) => r.lastMessageAt
  return rows.sort((a, b) => key(b) - key(a))
}

export function useThreadsVersion(): number {
  return useSyncExternalStore(threads.subscribe, threads.getVersion)
}

export function countIn(box: Box): number {
  return selectThreads({ box }).length
}

export function unreadIn(box: Box, addressId?: string | null): number {
  return selectThreads({ box, addressId }).filter((r) => r.unread).length
}
