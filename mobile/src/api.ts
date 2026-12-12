// The Convex functions the phone calls: the same ones the desktop calls, by name. Backend changes must stay
// compatible with released apps (CLAUDE.md), so the phone adds no functions of its own.
import { makeFunctionReference } from 'convex/server'

const query = <Args extends Record<string, unknown>, Ret>(name: string) => makeFunctionReference<'query', Args, Ret>(name)
const mutation = <Args extends Record<string, unknown>, Ret>(name: string) => makeFunctionReference<'mutation', Args, Ret>(name)
const action = <Args extends Record<string, unknown>, Ret>(name: string) => makeFunctionReference<'action', Args, Ret>(name)

export type Kind = 'person' | 'newsletter' | 'record' | 'update'
export type Folder = 'inbox' | 'later' | 'aside' | 'snoozed' | 'screener' | 'spam' | 'archive' | 'trash'
export type Participant = { name?: string; address: string }
export type Highlight = { kind?: string; title?: string; when?: number; label?: string } | null

/** A thread row as the sync log sends it (convex/lib/threadRow.ts syncRow). */
export type SyncRow = {
  id: string
  subject: string
  realSubject: string | null
  bounced: boolean
  snippet: string
  participants: Participant[]
  kind: Kind
  folder: Folder
  starred: boolean
  unread: boolean
  messageCount: number
  attachmentCount: number
  lastMessageAt: number
  addressId: string | null
  labels: string[]
  noReply: boolean
  snoozedUntil: number | null
  highlight: Highlight
  hidden: boolean
  sentAt: number
}

export type SignInResult = { ok: true; sessionToken: string } | { ok: false; error: string; needsCode?: boolean; ticket?: string }

export type Me = { username: string; userId?: string } & Record<string, unknown>
export type Address = { _id: string; address: string; name?: string; unread?: number } & Record<string, unknown>
export type ThreadMessage = {
  id: string
  from: Participant
  to: Participant[]
  subject: string
  date: number
  snippet: string
  text: string | null
  html?: string | null
  direction?: 'in' | 'out'
  bodyIncluded?: boolean
  unsubscribe?: unknown
  attachments?: { id?: string; name?: string; filename?: string; size?: number }[]
} & Record<string, unknown>
/** mail.thread: the list row plus its messages (convex/mail.ts threadPayload). */
export type ThreadPayload = SyncRow & { messages: ThreadMessage[] } & Record<string, unknown>
export type Alias = { id: string; address: string; local: string; domain: string; label: string; note: string | null; on: boolean; toAddress: string | null } & Record<string, unknown>
export type AliasList = { aliases: Alias[]; domain: { id: string; name: string } | null; on: number; off: number } & Record<string, unknown>

type Session = { sessionToken: string }

export const api = {
  account: {
    signIn: action<{ username: string; password: string; device: string; deviceId?: string }, SignInResult>('account:signIn'),
    completeWithCode: action<{ ticket: string; code: string }, SignInResult>('account:completeWithCode'),
  },
  sessions: {
    me: query<{ sessionToken?: string }, Me | null>('sessions:me'),
    touch: mutation<Session, unknown>('sessions:touch'),
    signOut: mutation<Session, unknown>('sessions:signOut'),
    signOutEverywhere: mutation<Session, unknown>('sessions:signOutEverywhere'),
  },
  sync: {
    snapshot: query<Session & { paginationOpts: { numItems: number; cursor: string | null } }, { head: number; page: SyncRow[]; isDone: boolean; continueCursor: string }>('sync:snapshot'),
    changes: query<Session & { after: number }, { head: number; changes: { seq: number; id: string; row: SyncRow | null }[]; more: boolean; reset: boolean } | null>('sync:changes'),
  },
  mail: {
    thread: query<Session & { threadId: string }, ThreadPayload | null>('mail:thread'),
    body: query<Session & { messageId: string }, { messageId: string; text: string | null; html: string | null } | null>('mail:body'),
    search: query<Session & { q: string; addressId?: string }, { results: (SyncRow & Record<string, unknown>)[]; errors: string[]; scanned: number }>('mail:search'),
    move: mutation<Session & { threadIds: string[]; folder: Folder }, unknown>('mail:move'),
    snooze: mutation<Session & { threadIds: string[]; until: number }, unknown>('mail:snooze'),
    star: mutation<Session & { threadIds: string[]; starred: boolean }, unknown>('mail:star'),
    setUnread: mutation<Session & { threadIds: string[]; unread: boolean }, unknown>('mail:setUnread'),
  },
  domains: {
    addresses: query<Session, Address[]>('domains:addresses'),
  },
  drafts: {
    start: mutation<Session & { mode: 'new' | 'reply' | 'replyAll' | 'forward'; messageId?: string; to?: string }, string>('drafts:start'),
    save: mutation<Session & { draftId: string; to?: string; cc?: string; subject?: string; body?: string }, unknown>('drafts:save'),
    queueSend: mutation<Session & { draftId: string; at?: number }, unknown>('drafts:queueSend'),
    cancelSend: mutation<Session & { draftId: string }, unknown>('drafts:cancelSend'),
    discard: mutation<Session & { draftId: string }, unknown>('drafts:discard'),
    get: query<Session & { draftId: string }, ({ id: string; to: string; subject: string; body: string; sending: boolean; error: string | null } & Record<string, unknown>) | null>('drafts:get'),
  },
  aliases: {
    list: query<Session, AliasList | null>('aliases:list'),
    suggestName: query<Session & { domainId?: string; seed: number }, { address: string; domainId: string; domain: string } | null>('aliases:suggestName'),
    create: mutation<Session & { domainId?: string; local?: string; suggested?: boolean; label: string; note?: string; toAddressId?: string }, unknown>('aliases:create'),
    update: mutation<Session & { id: string; on?: boolean; label?: string; note?: string }, unknown>('aliases:update'),
  },
}
