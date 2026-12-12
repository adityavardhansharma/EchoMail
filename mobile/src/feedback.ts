// Haptics (the native module) and the echo: the strip above the dock that says what just happened, with Undo.
import { useSyncExternalStore } from 'react'
import { Haptics } from 'app-haptics'

export type Haptic = 'tick' | 'tick2' | 'low' | 'low2' | 'back' | 'deactivate' | 'confirm' | 'reject' | 'longpress' | 'thud' | 'toggleOn' | 'toggleOff'

let engine: Haptics | null = null
export function haptic(effect: Haptic) {
  try {
    if (!engine) engine = new Haptics()
    engine.play(effect)
  } catch {
    // No haptics on this device: the picture already says the same thing.
  }
}

export type Echo = { text: string; sub?: string; undo?: () => void; id: number }

let current: Echo | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let seq = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())

/** Shows for 4 s above the dock. The dock itself never changes, so switching place is never blocked. */
export function echo(text: string, sub?: string, undo?: () => void, ms = 4000) {
  if (timer) clearTimeout(timer)
  current = { text, sub, undo, id: ++seq }
  emit()
  timer = setTimeout(() => {
    current = null
    emit()
  }, ms)
}

export function clearEcho() {
  if (timer) clearTimeout(timer)
  current = null
  emit()
}

export function useEcho(): Echo | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => current,
  )
}
