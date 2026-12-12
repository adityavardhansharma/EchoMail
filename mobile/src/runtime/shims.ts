// Globals the Convex client expects from a browser, built on what NitroUI's Hermes runtime provides.
// Import this first, before anything that loads `convex`.
import { WebSocket as NativeSocket } from 'nitro-networking'

type Listener = { remove(): void }

/**
 * The browser WebSocket surface Convex's socket manager uses (onopen/onmessage/onclose/onerror, readyState,
 * send, close with a code), over NitroUI's listener-based socket. The native socket reports no close codes,
 * so a close we asked for is 1000, a close after an error is 1006, and any other close is 1001 (going away),
 * which Convex treats as a normal reconnect.
 */
export class BrowserWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  readyState = BrowserWebSocket.CONNECTING
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer'
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  private socket: NativeSocket
  private subs: Listener[] = []
  private closeCode: number | null = null
  private failed = false
  private reason = ''

  constructor(url: string) {
    this.socket = new NativeSocket(url)
    this.subs.push(
      this.socket.addOnOpenedListener(() => {
        this.readyState = BrowserWebSocket.OPEN
        this.onopen?.({})
      }),
      this.socket.addOnMessageReceivedListener((data) => this.onmessage?.({ data })),
      this.socket.addOnErrorListener((error) => {
        this.failed = true
        this.reason = error?.message ?? 'connection failed'
        this.onerror?.(error)
      }),
      this.socket.addOnClosedListener(() => {
        this.readyState = BrowserWebSocket.CLOSED
        const code = this.closeCode ?? (this.failed ? 1006 : 1001)
        this.onclose?.({ code, reason: this.reason, wasClean: !this.failed })
        for (const s of this.subs) s.remove()
        this.subs = []
      }),
    )
  }

  send(data: string | ArrayBuffer) {
    this.socket.send(data).catch((error: Error) => this.onerror?.(error))
  }

  close(code = 1000, reason = '') {
    if (this.readyState === BrowserWebSocket.CLOSED) return
    this.closeCode = code
    this.reason = reason
    this.readyState = BrowserWebSocket.CLOSING
    this.socket.close()
  }
}

const g = globalThis as Record<string, unknown>

if (typeof g.TextEncoder === 'undefined') {
  /** UTF-8 only, which is all Convex asks of it (argument size checks). */
  class Utf8Encoder {
    readonly encoding = 'utf-8'
    encode(input = ''): Uint8Array {
      const out: number[] = []
      for (const ch of input) {
        let c = ch.codePointAt(0) ?? 0
        if (c < 0x80) out.push(c)
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
        else {
          c = Math.min(c, 0x10ffff)
          out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
        }
      }
      return new Uint8Array(out)
    }
  }
  g.TextEncoder = Utf8Encoder
}

const cryptoObject = (g.crypto ?? {}) as Record<string, unknown>
if (typeof cryptoObject.randomUUID !== 'function') {
  cryptoObject.randomUUID = () => {
    const hex = '0123456789abcdef'
    let id = ''
    for (let i = 0; i < 36; i++) {
      if (i === 8 || i === 13 || i === 18 || i === 23) id += '-'
      else if (i === 14) id += '4'
      else if (i === 19) id += hex[(Math.random() * 4) | 8]
      else id += hex[(Math.random() * 16) | 0]
    }
    return id
  }
  g.crypto = cryptoObject
}

if (typeof g.btoa === 'undefined') {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  g.btoa = (input: string) => {
    let out = ''
    for (let i = 0; i < input.length; i += 3) {
      const a = input.charCodeAt(i)
      const b = input.charCodeAt(i + 1)
      const c = input.charCodeAt(i + 2)
      out += chars[a >> 2] + chars[((a & 3) << 4) | (b >> 4 || 0)]
      out += Number.isNaN(b) ? '=' : chars[((b & 15) << 2) | (c >> 6 || 0)]
      out += Number.isNaN(c) ? '=' : chars[c & 63]
    }
    return out
  }
}
