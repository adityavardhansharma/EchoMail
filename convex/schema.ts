import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/** An AES-256-GCM ciphertext tagged with the key version that produced it. */
export const encrypted = v.object({ v: v.number(), iv: v.string(), ct: v.string() });

/** A stored blob: Cloudflare R2 in production, Convex file storage when R2 isn't configured (local dev). */
export const blobRef = v.union(v.object({ kind: v.literal("r2"), key: v.string() }), v.object({ kind: v.literal("convex"), storageId: v.id("_storage") }));

export const addr = v.object({ name: v.optional(v.string()), address: v.string() });

export const recordStatus = v.string(); // not_started | pending | verified | failed | temporary_failure (Resend doesn't enumerate them)

export const dnsRecord = v.object({
  record: v.string(), // SPF | DKIM | Receiving MX | Tracking …
  name: v.string(),
  type: v.string(),
  value: v.string(),
  ttl: v.optional(v.string()),
  priority: v.optional(v.number()),
  status: recordStatus,
});

export const kind = v.union(v.literal("person"), v.literal("newsletter"), v.literal("record"), v.literal("update"));

/** Where a thread lives. Phase 2 adds the triage places, the Screener and spam. */
export const folder = v.union(
  v.literal("inbox"),
  v.literal("later"), // reply later
  v.literal("aside"), // set aside, for reference
  v.literal("snoozed"),
  v.literal("screener"),
  v.literal("spam"),
  v.literal("archive"),
  v.literal("trash"),
);
export const agentScope = v.union(v.literal("read"), v.literal("organize"), v.literal("draft"), v.literal("send"), v.literal("configure"), v.literal("destroy"));

/** A thread's triage state before an agent changed it. */
export const threadSnapshot = v.object({
  threadId: v.id("threads"),
  folder: v.string(),
  unread: v.boolean(),
  starred: v.boolean(),
  labels: v.optional(v.array(v.string())),
  kind: v.string(),
  snoozedUntil: v.optional(v.number()),
  hiddenFromInbox: v.optional(v.boolean()),
  followUpAt: v.optional(v.number()),
});

export const viewMode = v.union(v.literal("classic"), v.literal("tabs"), v.literal("streams"), v.literal("split"), v.literal("sections"));

export const unsubscribeInfo = v.object({ http: v.optional(v.string()), mailto: v.optional(v.string()), oneClick: v.boolean() });
export const inviteInfo = v.object({
  method: v.string(), // REQUEST | CANCEL | REPLY …
  uid: v.string(),
  summary: v.string(),
  start: v.optional(v.number()),
  end: v.optional(v.number()),
  allDay: v.optional(v.boolean()),
  location: v.optional(v.string()),
  organizer: v.optional(v.string()),
  sequence: v.optional(v.number()),
  response: v.optional(v.string()), // what I answered: ACCEPTED | TENTATIVE | DECLINED
});

/** Release C: schema.org data from the mail (flight, stay, parcel, order…), see lib/highlights.ts. */
export const highlightV = v.object({
  type: v.string(),
  title: v.string(),
  start: v.optional(v.number()),
  end: v.optional(v.number()),
  place: v.optional(v.string()),
  code: v.optional(v.string()),
  codeLabel: v.optional(v.string()),
  detail: v.optional(v.string()),
  url: v.optional(v.string()),
  provider: v.optional(v.string()),
});

export const ruleCondition = v.object({
  from: v.optional(v.string()),
  to: v.optional(v.string()),
  subject: v.optional(v.string()),
  hasAttachment: v.optional(v.boolean()),
  list: v.optional(v.string()), // List-Id contains, or "any" for any mailing list
});
export const ruleActions = v.object({
  label: v.optional(v.string()),
  moveTo: v.optional(v.union(v.literal("archive"), v.literal("aside"), v.literal("later"), v.literal("trash"), v.literal("spam"))),
  markRead: v.optional(v.boolean()),
  star: v.optional(v.boolean()),
  kind: v.optional(kind),
  forwardTo: v.optional(v.string()),
});

export const broadcastBlock = v.object({
  type: v.union(v.literal("heading"), v.literal("text"), v.literal("image"), v.literal("button"), v.literal("divider")),
  text: v.optional(v.string()),
  url: v.optional(v.string()),
  alt: v.optional(v.string()),
  href: v.optional(v.string()),
  label: v.optional(v.string()),
});

export const inboundAttachment = v.object({
  filename: v.string(),
  contentType: v.string(),
  size: v.number(),
  contentId: v.optional(v.string()),
  inline: v.boolean(),
  blob: v.optional(blobRef),
  status: v.union(v.literal("stored"), v.literal("failed")),
});

/** A received message as ingest hands it to the database (insertInbound, and the inbound queue). */
export const inboundMessage = {
  userId: v.id("users"),
  addressId: v.optional(v.id("addresses")),
  recipientAddress: v.optional(v.string()),
  resendId: v.string(),
  messageId: v.string(),
  inReplyTo: v.optional(v.string()),
  references: v.array(v.string()),
  from: addr,
  to: v.array(addr),
  cc: v.array(addr),
  bcc: v.array(addr),
  replyTo: v.array(addr),
  subject: v.string(),
  subjectKey: v.string(),
  date: v.number(),
  snippet: v.string(),
  text: v.optional(v.string()),
  html: v.optional(v.string()),
  bodyBlob: v.optional(blobRef),
  auth: v.optional(v.object({ spf: v.optional(v.string()), dkim: v.optional(v.string()), dmarc: v.optional(v.string()) })),
  searchText: v.string(),
  kind,
  attachments: v.array(inboundAttachment),
  listId: v.optional(v.string()),
  unsubscribe: v.optional(unsubscribeInfo),
  invite: v.optional(inviteInfo),
  spam: v.optional(v.object({ score: v.number(), reasons: v.array(v.string()) })),
  aliasId: v.optional(v.id("aliases")),
  forceKind: v.optional(kind), // an alias set to deliver into a category (e.g. the Feed)
  reactionEmoji: v.optional(v.string()), // a valid Gmail-format reaction part; In-Reply-To names its target
  highlight: v.optional(highlightV),
};


export default defineSchema({
  users: defineTable({
    username: v.string(), // lowercase, unique
    passwordHash: v.string(), // scrypt$N$r$p$salt$hash
    createdAt: v.number(),
    // Phase 4: two-factor sign-in (TOTP). The secret is encrypted; pending holds a secret until its first code.
    totp: v.optional(encrypted),
    totpPending: v.optional(encrypted),
    totpLastStep: v.optional(v.number()), // a code is accepted once
    totpEnabledAt: v.optional(v.number()),
    deleting: v.optional(v.boolean()), // account deletion in progress: sign-in refused
  }).index("by_username", ["username"]),

  /** A password was right but a second factor is still needed (sign-in, or a Resend-based reset). */
  loginTickets: defineTable({
    userId: v.id("users"),
    ticketHash: v.string(),
    purpose: v.union(v.literal("signin"), v.literal("reset")),
    device: v.string(),
    payload: v.optional(encrypted), // reset: the new password hash and Resend credentials, applied after the code
    tries: v.number(),
    expiresAt: v.number(),
  })
    .index("by_ticket", ["ticketHash"])
    .index("by_user", ["userId"]),

  sessions: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(), // sha256 of the opaque token; the token itself is only on the device
    device: v.string(),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    expiresAt: v.number(),
    agentKeyId: v.optional(v.id("agentKeys")), // a short-lived session the agent gateway opened for one call
  })
    .index("by_token", ["tokenHash"])
    .index("by_user", ["userId"])
    .index("by_expires", ["expiresAt"]),

  recoveryCodes: defineTable({
    userId: v.id("users"),
    codeHash: v.string(), // scrypt, same format as passwords
    usedAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** One Resend connection per user. */
  resendConnections: defineTable({
    userId: v.id("users"),
    kind: v.union(v.literal("oauth"), v.literal("apiKey")),
    // oauth: {"accessToken","refreshToken","expiresAt"}; apiKey: {"apiKey"} — encrypted JSON.
    credentials: encrypted,
    scope: v.optional(v.string()),
    status: v.union(v.literal("ok"), v.literal("reconnect")),
    refreshLeaseUntil: v.optional(v.number()),
    // Our webhook inside the user's Resend account. routeId is the path segment we receive on.
    webhookId: v.string(),
    routeId: v.string(),
    webhookSecret: encrypted,
    connectedAt: v.number(),
    eventsVersion: v.optional(v.number()), // Phase 5: the webhook also carries delivery, open and click events
  })
    .index("by_user", ["userId"])
    .index("by_route", ["routeId"])
    .index("by_webhook", ["webhookId"]),

  /** The latest usage Resend reported for a connection (quota headers on API responses). */
  usage: defineTable({
    connectionId: v.id("resendConnections"),
    userId: v.id("users"),
    day: v.string(), // UTC day of dailyUsed
    month: v.string(), // UTC month of monthlyUsed
    dailyUsed: v.optional(v.number()),
    monthlyUsed: v.optional(v.number()),
    rateLimit: v.optional(v.number()),
    rateRemaining: v.optional(v.number()),
    // Free or paid, kept across days: concluded from the daily header (Free) or a send without it (paid).
    plan: v.optional(v.union(v.literal("free"), v.literal("paid"))),
    // UTC day a Free account first sent without the daily header; a second day of that means it upgraded.
    paidHint: v.optional(v.string()),
    // Resend refused a call for quota: daily (Free, until UTC midnight) or monthly (until the cycle resets).
    stopped: v.optional(v.object({ kind: v.union(v.literal("daily"), v.literal("monthly")), at: v.number() })),
    at: v.number(),
  })
    .index("by_connection", ["connectionId"])
    .index("by_user", ["userId"]),

  /** A verified Resend connection waiting for its username + password (signup step 2). */
  pendingConnections: defineTable({
    claimHash: v.string(),
    kind: v.union(v.literal("oauth"), v.literal("apiKey")),
    credentials: encrypted,
    scope: v.optional(v.string()),
    expiresAt: v.number(),
  }).index("by_claim", ["claimHash"]),

  /** Failed sign-in / reset attempts, for backoff and lockout. */
  attempts: defineTable({
    key: v.string(),
    failures: v.number(),
    lockedUntil: v.number(),
    lastAt: v.number(),
  }).index("by_key", ["key"]),

  /** Devices that have signed in before, so unknown-device lockouts don't block the owner. */
  knownDevices: defineTable({
    userId: v.id("users"),
    deviceHash: v.string(),
    lastSeenAt: v.number(),
  }).index("by_user_device", ["userId", "deviceHash"]),

  /** Raw verified webhook events. Phase 1 turns email.received into messages. */
  webhookEvents: defineTable({
    connectionId: v.id("resendConnections"),
    svixId: v.string(),
    type: v.string(),
    payload: v.string(),
    receivedAt: v.number(),
    // Phase 1: what ingest did with it.
    outcome: v.optional(v.string()),
  })
    .index("by_svix", ["svixId"])
    .index("by_received", ["receivedAt"])
    .index("by_connection", ["connectionId"]),

  // ---------------- Phase 1: core mail ----------------

  /** A Resend domain, mirrored. Resend holds DNS state; we cache it for instant rendering. */
  domains: defineTable({
    userId: v.id("users"),
    resendId: v.string(),
    name: v.string(),
    region: v.string(),
    status: v.string(),
    sending: v.boolean(),
    receiving: v.boolean(),
    records: v.array(dnsRecord),
    createdAt: v.number(),
    checkedAt: v.number(),
    // Phase 3
    forAliases: v.optional(v.boolean()), // an alias subdomain like relay.example.com
    catchAll: v.optional(v.boolean()), // unknown addresses here become aliases on first mail
    catchAllTo: v.optional(v.id("addresses")), // the inbox catch-all aliases deliver to
  })
    .index("by_user", ["userId", "name"])
    .index("by_resend", ["resendId"])
    .index("by_status", ["status"]),

  /** One inbox per address on a verified domain. */
  addresses: defineTable({
    userId: v.id("users"),
    domainId: v.id("domains"),
    address: v.string(), // lowercase, full
    displayName: v.optional(v.string()),
    signature: v.optional(v.string()),
    screener: v.optional(v.boolean()), // per-inbox override of the global Screener switch
    viewMode: v.optional(viewMode), // per-inbox override of the global view
    createdAt: v.number(),
  })
    .index("by_user", ["userId", "address"])
    .index("by_address", ["address"])
    .index("by_domain", ["domainId"]),

  threads: defineTable({
    userId: v.id("users"),
    addressId: v.optional(v.id("addresses")), // the inbox it belongs to
    subject: v.string(),
    subjectKey: v.string(), // normalized, for the fallback match
    participantsKey: v.string(),
    participants: v.array(addr), // newest senders first, for the list row
    snippet: v.string(),
    kind,
    folder,
    starred: v.boolean(),
    unread: v.boolean(),
    messageCount: v.number(),
    attachmentCount: v.number(),
    lastMessageAt: v.number(),
    lastInboundAt: v.optional(v.number()),
    lastSentAt: v.optional(v.number()),
    trashedAt: v.optional(v.number()),
    // Phase 2
    labels: v.optional(v.array(v.string())),
    snoozedUntil: v.optional(v.number()),
    followUpAt: v.optional(v.number()),
    noReply: v.optional(v.boolean()), // follow-up came due with no answer
    hiddenFromInbox: v.optional(v.boolean()), // a sender inbox took it out of the main inbox
    lastFromAddress: v.optional(v.string()),
    aliasId: v.optional(v.id("aliases")), // Phase 3: the alias it arrived on
    // Phase 4: shared inboxes
    assigneeId: v.optional(v.id("users")),
    teamStatus: v.optional(v.union(v.literal("open"), v.literal("pending"), v.literal("done"))), // unset = open
    // Phase 5: the broadcast this thread collects replies for
    broadcastId: v.optional(v.id("broadcasts")),
    // Release B: a subject you gave the thread yourself (display only; replies keep the real one)
    customSubject: v.optional(v.string()),
    // Release B: a message you sent in it bounced; cleared by the next send
    bounced: v.optional(v.boolean()),
    highlight: v.optional(highlightV), // Release C: the newest highlight in the thread, for the row chip
    hasMerges: v.optional(v.boolean()), // true while undoable threadMerges exist for this thread
  })
    .index("by_folder", ["userId", "folder", "lastMessageAt"])
    .index("by_user_date", ["userId", "lastMessageAt"])
    .index("by_folder_kind", ["userId", "folder", "kind", "lastMessageAt"])
    .index("by_snooze", ["snoozedUntil"])
    .index("by_followup", ["followUpAt"])
    .index("by_address_folder", ["userId", "addressId", "folder", "lastMessageAt"])
    .index("by_unread", ["userId", "folder", "unread", "addressId"])
    .index("by_starred", ["userId", "starred", "lastMessageAt"])
    .index("by_sent", ["userId", "lastSentAt"])
    .index("by_subject", ["userId", "subjectKey", "lastMessageAt"])
    .index("by_trashed", ["trashedAt"])
    .index("by_address_team", ["addressId", "teamStatus", "lastMessageAt"]),

  messages: defineTable({
    userId: v.id("users"),
    threadId: v.id("threads"),
    addressId: v.optional(v.id("addresses")),
    direction: v.union(v.literal("in"), v.literal("out")),
    resendId: v.optional(v.string()), // email_id for received mail, send id for sent mail
    messageId: v.string(), // RFC 5322 Message-ID, with brackets
    inReplyTo: v.optional(v.string()),
    references: v.array(v.string()),
    from: addr,
    to: v.array(addr),
    cc: v.array(addr),
    bcc: v.array(addr),
    replyTo: v.array(addr),
    recipientAddress: v.optional(v.string()), // which of my addresses it came to / went from
    subject: v.string(),
    date: v.number(),
    snippet: v.string(),
    text: v.optional(v.string()),
    html: v.optional(v.string()),
    bodyBlob: v.optional(blobRef), // HTML too large to keep inline
    hasRemoteContent: v.optional(v.boolean()),
    fromAddress: v.optional(v.string()), // = from.address, top level so it can be indexed
    fromDomain: v.optional(v.string()),
    listId: v.optional(v.string()),
    unsubscribe: v.optional(unsubscribeInfo),
    unsubscribedAt: v.optional(v.number()),
    invite: v.optional(inviteInfo),
    spam: v.optional(v.object({ score: v.number(), reasons: v.array(v.string()) })),
    aliasId: v.optional(v.id("aliases")),
    auth: v.optional(v.object({ spf: v.optional(v.string()), dkim: v.optional(v.string()), dmarc: v.optional(v.string()) })),
    // Legacy: new messages keep searchable text in `searchDocs` and bodies in `messageBodies`, so this doc stays
    // small (it is rewritten on every read/star/move). Old rows keep it until the backfill moves it.
    searchText: v.optional(v.string()),
    hasAttachments: v.boolean(),
    // Denormalized from the thread so search can filter on them.
    folder,
    unread: v.boolean(),
    starred: v.boolean(),
    sentBy: v.optional(v.id("users")), // Phase 4: a shared-inbox member who wrote it
    importId: v.optional(v.id("imports")), // Phase 4: came from an .mbox / .eml import
    // Release B: what Resend reported about mail I sent (never opens or clicks)
    delivery: v.optional(v.object({ status: v.string(), at: v.number(), reason: v.optional(v.string()), detail: v.optional(v.string()) })),
    // Release B: an emoji reaction (Gmail's format) to another message in the thread; shown on that message, not as mail
    reaction: v.optional(v.object({ emoji: v.string(), targetId: v.id("messages") })),
    highlight: v.optional(highlightV), // Release C: structured data from an authenticated sender
  })
    .index("by_resend", ["resendId"])
    .index("by_message_id", ["userId", "messageId"])
    .index("by_thread", ["threadId", "date"])
    .index("by_user_date", ["userId", "date"])
    .index("by_from", ["userId", "fromAddress", "date"])
    .index("by_from_domain", ["userId", "fromDomain", "date"])
    .index("by_user_direction_date", ["userId", "direction", "date"])
    .searchIndex("search", { searchField: "searchText", filterFields: ["userId", "folder", "addressId", "hasAttachments"] }),

  // A message's body, written once and never patched: subscriptions on it never re-run, and the client caches it
  // forever by message id. Big HTML still lives in storage (messages.bodyBlob).
  messageBodies: defineTable({
    userId: v.id("users"),
    messageId: v.id("messages"),
    text: v.optional(v.string()),
    html: v.optional(v.string()),
  })
    .index("by_message", ["messageId"])
    .index("by_user", ["userId"]),

  // Full-text search, one row per message. Only its filter fields ever change (folder, thread, inbox).
  searchDocs: defineTable({
    userId: v.id("users"),
    messageId: v.id("messages"),
    threadId: v.id("threads"),
    date: v.number(),
    folder,
    addressId: v.optional(v.id("addresses")),
    hasAttachments: v.boolean(),
    searchText: v.string(),
  })
    .index("by_message", ["messageId"])
    .index("by_user", ["userId"])
    .searchIndex("search", { searchField: "searchText", filterFields: ["userId", "folder", "addressId", "hasAttachments"] }),

  // Sidebar counts, kept up to date by triggers on threads and drafts (convex/functions.ts) instead of scanning.
  userCounters: defineTable({
    userId: v.id("users"),
    inboxUnread: v.number(), // visible inbox threads that are unread
    inboxVisible: v.number(), // visible inbox threads
    byAddress: v.record(v.string(), v.number()), // unread visible inbox threads per address id
    byKind: v.record(v.string(), v.number()), // unread visible inbox threads per kind
    later: v.number(),
    aside: v.number(),
    snoozed: v.number(),
    screener: v.number(),
    spam: v.number(),
    labels: v.array(v.object({ label: v.string(), n: v.number() })), // labels on inbox threads
    drafts: v.number(),
    scheduled: v.number(),
    aliasesOn: v.optional(v.number()), // active aliases count (kept by trigger, avoids scanning aliases)
    building: v.optional(v.boolean()), // a recount is in progress: counts.ts keeps scanning until it's done
  }).index("by_user", ["userId"]),

  // Delta sync. Every change to a thread's list row is appended here with the user's next sequence number; clients
  // keep threads in memory and ask only for what came after the last number they saw (convex/sync.ts).
  syncLog: defineTable({
    userId: v.id("users"),
    seq: v.number(),
    threadId: v.id("threads"),
    row: v.union(v.any(), v.null()), // the thread's SyncRow after the change; null when it was deleted
    at: v.number(),
  })
    .index("by_user_seq", ["userId", "seq"])
    .index("by_at", ["at"]),
  /** The last sequence number handed out per user, and the oldest one still in syncLog. */
  syncHeads: defineTable({
    userId: v.id("users"),
    seq: v.number(),
    floor: v.number(),
  }).index("by_user", ["userId"]),

  // Progress of long-running data jobs (migrations.ts), so they resume and so triggers know what's been counted.
  migrationState: defineTable({
    name: v.string(),
    phase: v.string(),
    start: v.number(), // rows created at or after this aren't scanned: triggers count them as they happen
    threadsUpTo: v.number(), // _creationTime of the last thread counted
    draftsUpTo: v.number(),
    cursor: v.union(v.string(), v.null()),
    processed: v.number(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  attachments: defineTable({
    userId: v.id("users"),
    messageId: v.optional(v.id("messages")),
    draftId: v.optional(v.id("drafts")),
    filename: v.string(),
    contentType: v.string(),
    size: v.number(),
    contentId: v.optional(v.string()),
    inline: v.boolean(),
    blob: v.optional(blobRef),
    status: v.union(v.literal("stored"), v.literal("pending"), v.literal("failed")),
    // Forwarded attachments share the original's blob; the original keeps ownership.
    copiedFrom: v.optional(v.id("attachments")),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_user", ["userId"])
    .index("by_draft", ["draftId"])
    .index("by_copied", ["copiedFrom"]),

  /** Every received email id we've handled (stored or dropped), so webhooks and reconciliation never double up. */
  // Received mail waiting to be written. Ingest actions add rows (no shared documents, so no write conflicts);
  // one drain per user applies them in batches: one counters update and one round of query updates per batch.
  inboundQueue: defineTable({
    userId: v.id("users"),
    message: v.object(inboundMessage),
    forwarded: v.number(), // alias stats, applied with the message
    attempts: v.number(),
    enqueuedAt: v.number(),
  }).index("by_user", ["userId", "enqueuedAt"]),
  inboundSeen: defineTable({
    resendId: v.string(),
    userId: v.id("users"),
    outcome: v.string(), // stored | dropped | failed
    at: v.number(),
  })
    .index("by_resend", ["resendId"])
    .index("by_at", ["at"])
    .index("by_user", ["userId"]),

  drafts: defineTable({
    userId: v.id("users"),
    mode: v.union(v.literal("new"), v.literal("reply"), v.literal("replyAll"), v.literal("forward")),
    threadId: v.optional(v.id("threads")),
    replyToMessageId: v.optional(v.id("messages")),
    fromAddressId: v.optional(v.id("addresses")),
    to: v.string(),
    cc: v.string(),
    bcc: v.string(),
    subject: v.string(),
    body: v.string(),
    sending: v.optional(v.boolean()),
    error: v.optional(v.string()),
    updatedAt: v.number(),
    // Phase 2: undo send / send later
    sendAt: v.optional(v.number()),
    sendJob: v.optional(v.id("_scheduled_functions")),
    sendKind: v.optional(v.union(v.literal("undo"), v.literal("later"))),
    followUpDays: v.optional(v.number()),
    fromAliasId: v.optional(v.id("aliases")), // Phase 3: send from an alias instead of an address
  })
    .index("by_send_at", ["userId", "sendAt"])
    .index("by_user", ["userId", "updatedAt"])
    .index("by_thread", ["threadId"]),

  // ---------------- Phase 2: productivity ----------------

  settings: defineTable({
    userId: v.id("users"),
    viewMode: viewMode,
    undoSeconds: v.number(), // 0 turns undo send off
    screener: v.boolean(),
    screenerSince: v.optional(v.number()),
    followUpDays: v.number(), // default for "bring it back if nobody replies"; 0 = off by default
    coach: v.boolean(), // shortcut hints when the mouse is used
    onboarded: v.boolean(),
    postalAddress: v.optional(v.string()), // Phase 5: required in every broadcast footer
    doneToday: v.optional(v.object({ day: v.string(), count: v.number(), firstAt: v.number(), lastAt: v.number() })),
    usageWarnAt: v.optional(v.number()), // percent of a Resend limit before the echo line says anything (70, 80 or 90)
    notifyLowQuota: v.optional(v.boolean()), // desktop notification when 5 emails are left today
    bundles: v.optional(v.boolean()), // group mail from the same non-person sender into one inbox row; unset = on
    // When this account first finished (or skipped) the phone lessons. The phone UI differs from desktop, so a
    // desktop user still gets lessons on their first phone; unset = not yet.
    phoneLessonsAt: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  /** Built from correspondence; ranks autocomplete and decides who skips the Screener. */
  contacts: defineTable({
    userId: v.id("users"),
    address: v.string(),
    name: v.optional(v.string()),
    // Where the name came from: "you" (set by hand) > "self" (their own From line) > "others" (a To/Cc someone typed).
    nameSource: v.optional(v.union(v.literal("you"), v.literal("self"), v.literal("others"))),
    sent: v.number(), // times I wrote to them
    received: v.number(), // times they wrote to me
    lastAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_user", ["userId", "address"])
    .index("by_user_last", ["userId", "lastAt"]),

  /** Allow / block lists from Mark as spam, Not spam and the Screener. `sender` is an address or "@domain". */
  senderLists: defineTable({
    userId: v.id("users"),
    sender: v.string(),
    list: v.union(v.literal("allow"), v.literal("block")),
    kind: v.optional(kind), // Screener "approve into" category, also the sender's default category
    at: v.number(),
  }).index("by_user", ["userId", "sender"]),

  templates: defineTable({
    userId: v.id("users"),
    kind: v.union(v.literal("template"), v.literal("snippet")),
    name: v.string(),
    subject: v.optional(v.string()),
    body: v.string(),
    updatedAt: v.number(),
  }).index("by_user", ["userId", "name"]),

  rules: defineTable({
    userId: v.id("users"),
    name: v.string(),
    enabled: v.boolean(),
    order: v.number(),
    when: ruleCondition,
    then: ruleActions,
    hits: v.number(),
    createdAt: v.number(),
  }).index("by_user", ["userId", "order"]),

  /** A sender turned into its own inbox: a saved filter by exact address or whole domain. */
  senderInboxes: defineTable({
    userId: v.id("users"),
    name: v.string(),
    match: v.array(v.object({ kind: v.union(v.literal("address"), v.literal("domain")), value: v.string() })),
    keepInInbox: v.boolean(),
    includeReplies: v.boolean(),
    order: v.number(),
    createdAt: v.number(),
    // Unread threads in the inbox from these senders, kept current (convex/functions.ts) instead of counted by a
    // scan on every read. Unset until the inbox has been indexed into senderInboxThreads.
    unread: v.optional(v.number()),
  }).index("by_user", ["userId", "order"]),

  /** Which threads belong to which sender inbox (any message in the thread from a matching sender). */
  senderInboxThreads: defineTable({
    userId: v.id("users"),
    inboxId: v.id("senderInboxes"),
    threadId: v.id("threads"),
  })
    .index("by_inbox", ["inboxId", "threadId"])
    .index("by_thread", ["threadId"]),

  /** Custom splits for the Split view: a name and a search query. */
  splits: defineTable({
    userId: v.id("users"),
    name: v.string(),
    query: v.string(),
    order: v.number(),
  }).index("by_user", ["userId", "order"]),

  // ---------------- Phase 3: privacy & addressing ----------------

  /** A private address that delivers to an inbox and/or verified outside mailboxes. */
  aliases: defineTable({
    userId: v.id("users"),
    domainId: v.id("domains"),
    address: v.string(), // lowercase, full
    kind: v.union(v.literal("random"), v.literal("custom"), v.literal("catchall")),
    label: v.string(),
    note: v.optional(v.string()),
    status: v.union(v.literal("on"), v.literal("off"), v.literal("deleted")), // deleted = tombstone: blocked forever, never reissued
    toAddressId: v.optional(v.id("addresses")), // deliver into this EchoMail inbox
    toKind: v.optional(kind), // e.g. newsletter = the Feed
    forwardTo: v.array(v.id("forwardDestinations")),
    received: v.number(),
    forwarded: v.number(),
    replied: v.number(),
    sent: v.number(),
    blocked: v.number(),
    lastAt: v.optional(v.number()),
    trusted: v.array(v.string()), // sender organizations this alias was made for
    leak: v.optional(v.object({ domains: v.array(v.string()), messages: v.number(), senders: v.array(v.string()), since: v.number() })),
    disableToken: v.optional(v.string()), // legacy plaintext token (migrated to disableTokenHash)
    disableTokenHash: v.optional(v.string()), // sha256Hex of one-click disable token in forwarded emails
    createdAt: v.number(),
  })
    .index("by_user", ["userId", "createdAt"])
    .index("by_user_status", ["userId", "status"])
    .index("by_address", ["address"])
    .index("by_disable_token", ["disableToken"])
    .index("by_disable_hash", ["disableTokenHash"]),

  /** Outside mailboxes aliases may forward to; each must confirm by link first. */
  forwardDestinations: defineTable({
    userId: v.id("users"),
    email: v.string(),
    verified: v.boolean(),
    tokenHash: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    verifiedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId", "email"])
    .index("by_token", ["tokenHash"]),

  /**
   * One per (alias, outside sender). Forwards come from it; a reply sent to it from a verified
   * destination goes back out from the alias, so the destination's address never shows.
   */
  reverseAliases: defineTable({
    userId: v.id("users"),
    aliasId: v.id("aliases"),
    address: v.string(),
    contact: v.string(),
    contactName: v.optional(v.string()),
    lastMessageId: v.optional(v.string()), // the contact's latest Message-ID, for threading replies
    createdAt: v.number(),
  })
    .index("by_address", ["address"])
    .index("by_alias_contact", ["aliasId", "contact"])
    .index("by_user", ["userId"]),

  /** Senders whose remote images always load. */
  imageAllow: defineTable({
    userId: v.id("users"),
    sender: v.string(),
  }).index("by_user", ["userId", "sender"]),

  // ---------------- Phase 4: migration, teams & data ----------------

  /** An .mbox or .eml import. Progress lives here so it can resume after a restart. */
  imports: defineTable({
    userId: v.id("users"),
    name: v.string(),
    format: v.union(v.literal("mbox"), v.literal("eml")),
    size: v.number(),
    fingerprint: v.string(), // size + mtime + head hash, to resume only the same file
    placeIn: v.union(v.literal("archive"), v.literal("inbox")), // where mail without folder info goes
    status: v.union(v.literal("running"), v.literal("paused"), v.literal("done"), v.literal("failed")),
    offset: v.number(), // bytes read (mbox) or files done (eml)
    imported: v.number(),
    duplicates: v.number(),
    failed: v.number(),
    error: v.optional(v.string()),
    startedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId", "startedAt"])
    .index("by_fingerprint", ["userId", "fingerprint"]),

  /**
   * Fetching an address's earlier mail out of Resend (its last 30 days, received and sent). One run per address
   * at a time and one active run per user; the rest wait as "queued". Scanning lists Resend's mail and keeps
   * what belongs to the address as historyItems; fetching stores each item through the import path (no rules,
   * forwards or notifications). `gen` changes on every (re)start so a stale step stops instead of doubling up.
   */
  historyRuns: defineTable({
    userId: v.id("users"),
    addressId: v.id("addresses"),
    address: v.string(),
    trigger: v.union(v.literal("auto"), v.literal("manual")),
    status: v.union(v.literal("queued"), v.literal("scanning"), v.literal("fetching"), v.literal("done"), v.literal("failed"), v.literal("cancelled")),
    phase: v.union(v.literal("received"), v.literal("sent")), // what scanning is listing
    cursor: v.optional(v.string()), // the last Resend id of the previous page
    pages: v.number(), // pages listed in the current phase
    scanned: v.number(), // emails looked at
    found: v.number(), // items kept
    done: v.number(), // items handled (imported + duplicates + failed)
    imported: v.number(),
    duplicates: v.number(),
    failed: v.number(),
    received: v.number(), // imported, by direction
    sent: v.number(),
    note: v.optional(v.string()), // something left out on purpose (e.g. sent mail unavailable)
    error: v.optional(v.string()),
    gen: v.number(),
    startedAt: v.number(),
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId", "startedAt"])
    .index("by_user_status", ["userId", "status", "startedAt"])
    .index("by_address", ["addressId", "startedAt"])
    .index("by_status", ["status", "updatedAt"]),
  historyItems: defineTable({
    runId: v.id("historyRuns"),
    resendId: v.string(),
    direction: v.union(v.literal("in"), v.literal("out")),
    at: v.number(), // Resend's created_at: fetched oldest first so threads build in order
    state: v.union(v.literal("pending"), v.literal("done")),
  })
    .index("by_run", ["runId", "state", "at"])
    .index("by_run_resend", ["runId", "resendId"]),

  /** Someone invited to an address. The owner keeps the mail and the Resend connection. */
  inboxMembers: defineTable({
    addressId: v.id("addresses"),
    ownerId: v.id("users"),
    userId: v.id("users"),
    role: v.union(v.literal("member"), v.literal("viewer")),
    status: v.union(v.literal("invited"), v.literal("active")),
    invitedAt: v.number(),
    joinedAt: v.optional(v.number()),
  })
    .index("by_address", ["addressId", "userId"])
    .index("by_user", ["userId"])
    .index("by_owner", ["ownerId"]),

  /** A merge you can take back: the merged-away thread as it was, and which messages came with it. */
  threadMerges: defineTable({
    userId: v.id("users"),
    intoId: v.id("threads"),
    from: v.any(), // the merged thread's fields, minus _id and _creationTime
    messageIds: v.array(v.id("messages")),
    at: v.number(),
  }).index("by_into", ["intoId", "at"]),

  /** Notes only the team sees, under a shared thread. */
  threadNotes: defineTable({
    threadId: v.id("threads"),
    ownerId: v.id("users"),
    authorId: v.id("users"),
    body: v.string(),
    at: v.number(),
  })
    .index("by_thread", ["threadId", "at"])
    .index("by_owner", ["ownerId"]),

  /** Who is looking at or answering a shared thread right now (heartbeat every ~10 s). */
  presence: defineTable({
    threadId: v.id("threads"),
    userId: v.id("users"),
    state: v.union(v.literal("viewing"), v.literal("replying")),
    at: v.number(),
  })
    .index("by_thread", ["threadId", "at"])
    .index("by_user", ["userId", "threadId"]),

  // ---------------- Phase 5: broadcasts & lists ----------------

  lists: defineTable({
    userId: v.id("users"),
    name: v.string(),
    description: v.optional(v.string()),
    createdAt: v.number(),
    counts: v.optional(
      v.object({
        pending: v.number(),
        subscribed: v.number(),
        unsubscribed: v.number(),
        bounced: v.number(),
        complained: v.number(),
      }),
    ),
  }).index("by_user", ["userId", "name"]),

  listContacts: defineTable({
    userId: v.id("users"),
    listId: v.id("lists"),
    email: v.string(),
    name: v.optional(v.string()),
    fields: v.record(v.string(), v.string()),
    tags: v.array(v.string()),
    status: v.union(v.literal("pending"), v.literal("subscribed"), v.literal("unsubscribed"), v.literal("bounced"), v.literal("complained")),
    source: v.union(v.literal("manual"), v.literal("csv"), v.literal("form")),
    confirmSentAt: v.optional(v.number()),
    subscribedAt: v.optional(v.number()),
    unsubscribedAt: v.optional(v.number()),
    opens: v.number(),
    clicks: v.number(),
    lastActivityAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_list", ["listId", "email"])
    .index("by_list_status", ["listId", "status"])
    .index("by_user", ["userId"]),

  /** A hosted signup endpoint for a list, embeddable on the user's website. */
  signupForms: defineTable({
    userId: v.id("users"),
    listId: v.id("lists"),
    publicId: v.string(),
    name: v.string(),
    doubleOptIn: v.boolean(),
    fromAddressId: v.id("addresses"),
    tags: v.array(v.string()), // added to everyone who signs up here
    successUrl: v.optional(v.string()),
    submissions: v.number(),
    createdAt: v.number(),
  })
    .index("by_public", ["publicId"])
    .index("by_user", ["userId"]),

  broadcasts: defineTable({
    userId: v.id("users"),
    name: v.string(),
    subject: v.string(),
    preheader: v.optional(v.string()),
    fromAddressId: v.optional(v.id("addresses")),
    replyToAddressId: v.optional(v.id("addresses")), // replies land in this inbox, threaded under the broadcast
    listId: v.optional(v.id("lists")),
    segment: v.optional(v.object({ tags: v.optional(v.array(v.string())), field: v.optional(v.object({ key: v.string(), value: v.string() })), engagement: v.optional(v.union(v.literal("opened"), v.literal("clicked"), v.literal("notOpened"))) })),
    blocks: v.array(broadcastBlock),
    status: v.union(v.literal("draft"), v.literal("scheduled"), v.literal("sending"), v.literal("sent"), v.literal("failed")),
    isTemplate: v.optional(v.boolean()),
    sendAt: v.optional(v.number()),
    sendJob: v.optional(v.id("_scheduled_functions")),
    sentAt: v.optional(v.number()),
    recipients: v.number(),
    sentCount: v.number(),
    stats: v.object({ delivered: v.number(), opened: v.number(), clicked: v.number(), bounced: v.number(), complained: v.number(), unsubscribed: v.number(), failed: v.number() }),
    threadId: v.optional(v.id("threads")),
    rootMessageId: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId", "updatedAt"])
    .index("by_thread", ["threadId"]),

  /** One per recipient of a broadcast: what Resend reported back about it. */
  broadcastSends: defineTable({
    userId: v.id("users"),
    broadcastId: v.id("broadcasts"),
    contactId: v.id("listContacts"),
    email: v.string(),
    status: v.union(v.literal("queued"), v.literal("sent"), v.literal("delivered"), v.literal("bounced"), v.literal("complained"), v.literal("failed")),
    resendId: v.optional(v.string()),
    openedAt: v.optional(v.number()),
    clickedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_broadcast", ["broadcastId", "status"])
    .index("by_resend", ["resendId"])
    .index("by_contact", ["contactId", "at"])
    .index("by_user", ["userId"]),

  /** Phase 6: a key an AI agent uses through the local MCP server. Only its hash is stored. */
  agentKeys: defineTable({
    userId: v.id("users"),
    name: v.string(),
    keyHash: v.string(), // sha256 of the `emk_…` key, shown once
    prefix: v.string(), // first characters, so the user can tell keys apart
    scopes: v.array(agentScope),
    sendHoldMinutes: v.number(), // sends wait under Scheduled this long; 0 = at once
    sendsPerHour: v.number(),
    createdAt: v.number(),
    expiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
    // Fixed-window usage counters.
    usageDay: v.optional(v.number()), // days since epoch
    callsToday: v.optional(v.number()),
    sendWindowStart: v.optional(v.number()),
    sendsInWindow: v.optional(v.number()),
  })
    .index("by_hash", ["keyHash"])
    .index("by_user", ["userId", "createdAt"]),

  /** What an agent changed, with the thread states before it, so it can be undone. */
  agentActions: defineTable({
    userId: v.id("users"),
    keyId: v.id("agentKeys"),
    keyName: v.string(),
    runId: v.optional(v.string()), // one MCP server process
    tool: v.string(),
    summary: v.string(),
    count: v.number(),
    before: v.optional(v.array(threadSnapshot)),
    undoable: v.boolean(),
    undoneAt: v.optional(v.number()),
    at: v.number(),
  })
    .index("by_user", ["userId", "at"])
    .index("by_key", ["keyId", "at"])
    .index("by_run", ["keyId", "runId", "at"]),

  /** Dry-run tokens: a big or destructive change is confirmed with the token its preview returned. */
  agentConfirms: defineTable({
    keyId: v.id("agentKeys"),
    tokenHash: v.string(),
    fingerprint: v.string(), // sha256 of the selector and action it was issued for
    expiresAt: v.number(),
  })
    .index("by_token", ["tokenHash"])
    .index("by_expires", ["expiresAt"]),
});
