// Places: the mail places and tools behind the dock's grid button, and which two sit in the dock.
import { useSyncExternalStore } from 'react'
import type { IconName } from './icons'
import { storage } from './storage'
import type { Box } from './store'

export type Tool = 'files' | 'contacts' | 'cleanup' | 'broadcasts' | 'lists' | 'aliases' | 'domains' | 'team' | 'settings'
export type Slot = Box | Tool | 'search'

export const MAIL_PLACES: { box: Box; icon: IconName; label: string }[] = [
  { box: 'aside', icon: 'aside', label: 'Set aside' },
  { box: 'snoozed', icon: 'snooze', label: 'Snoozed' },
  { box: 'screener', icon: 'screener', label: 'Screener' },
  { box: 'pinned', icon: 'pin', label: 'Pinned' },
  { box: 'drafts', icon: 'drafts', label: 'Drafts' },
  { box: 'sent', icon: 'sent', label: 'Sent' },
  { box: 'archive', icon: 'done', label: 'Done' },
  { box: 'spam', icon: 'spam', label: 'Spam' },
  { box: 'trash', icon: 'trash', label: 'Trash' },
]

export const TOOLS: { tool: Tool; icon: IconName; label: string }[] = [
  { tool: 'files', icon: 'file', label: 'Files' },
  { tool: 'contacts', icon: 'contacts', label: 'Contacts' },
  { tool: 'cleanup', icon: 'bars', label: 'Cleanup' },
  { tool: 'broadcasts', icon: 'broadcast', label: 'Broadcasts' },
  { tool: 'lists', icon: 'list', label: 'Lists' },
  { tool: 'aliases', icon: 'at', label: 'Aliases' },
  { tool: 'domains', icon: 'globe', label: 'Domains' },
  { tool: 'team', icon: 'team', label: 'Team' },
  { tool: 'settings', icon: 'settings', label: 'Settings' },
]

/** What can sit in the dock's two middle slots. */
export const DOCKABLE: { slot: Slot; icon: IconName; label: string }[] = [
  { slot: 'later', icon: 'later', label: 'Reply later' },
  { slot: 'search', icon: 'search', label: 'Search' },
  { slot: 'aside', icon: 'aside', label: 'Set aside' },
  { slot: 'snoozed', icon: 'snooze', label: 'Snoozed' },
  { slot: 'screener', icon: 'screener', label: 'Screener' },
  { slot: 'pinned', icon: 'pin', label: 'Pinned' },
  { slot: 'drafts', icon: 'drafts', label: 'Drafts' },
  { slot: 'sent', icon: 'sent', label: 'Sent' },
  { slot: 'archive', icon: 'done', label: 'Done' },
  { slot: 'files', icon: 'file', label: 'Files' },
  { slot: 'contacts', icon: 'contacts', label: 'Contacts' },
  { slot: 'cleanup', icon: 'bars', label: 'Cleanup' },
  { slot: 'aliases', icon: 'at', label: 'Aliases' },
  { slot: 'broadcasts', icon: 'broadcast', label: 'Broadcasts' },
]

export const isTool = (s: Slot): s is Tool => TOOLS.some((t) => t.tool === s)

const DEFAULT_SLOTS: [Slot, Slot] = ['later', 'search']
let slots: [Slot, Slot] = storage.getJson<[Slot, Slot]>('dockSlots') ?? DEFAULT_SLOTS
const listeners = new Set<() => void>()

export function setDockSlot(index: 0 | 1, slot: Slot) {
  const next: [Slot, Slot] = [...slots]
  const other = next.indexOf(slot)
  if (other >= 0 && other !== index) next[other] = next[index]
  next[index] = slot
  slots = next
  storage.setJson('dockSlots', slots)
  listeners.forEach((fn) => fn())
}

export function resetDock() {
  slots = DEFAULT_SLOTS
  storage.setJson('dockSlots', slots)
  listeners.forEach((fn) => fn())
}

export function useDockSlots(): [Slot, Slot] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => slots,
  )
}

export function slotMeta(s: Slot): { icon: IconName; label: string } {
  return DOCKABLE.find((d) => d.slot === s) ?? { icon: 'inbox', label: 'Inbox' }
}
