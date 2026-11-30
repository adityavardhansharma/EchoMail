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

export const folder = v.union(v.literal("inbox"), v.literal("archive"), v.literal("trash"));
export const kind = v.union(v.literal("person"), v.literal("newsletter"), v.literal("record"), v.literal("update"));

export default defineSchema({
  users: defineTable({
    username: v.string(), // lowercase, unique
    passwordHash: v.string(), // scrypt$N$r$p$salt$hash
    createdAt: v.number(),
  }).index("by_username", ["username"]),

  sessions: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(), // sha256 of the opaque token; the token itself is only on the device
    device: v.string(),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_token", ["tokenHash"])
    .index("by_user", ["userId"]),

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
  })
    .index("by_user", ["userId"])
    .index("by_route", ["routeId"])
    .index("by_webhook", ["webhookId"]),

  /** A verified Resend connection waiting for its username + password (signup step 2). */
  pendingConnections: defineTable({
    claimHash: v.string(),
    kind: v.union(v.literal("oauth"), v.literal("apiKey")),
    credentials: encrypted,
    scope: v.optional(v.string()),
    expiresAt: v.number(),
  }).index("by_claim", ["claimHash"]),

  /** Failed sign-in / reset attempts, for backoff and lockout. Keyed by "signin:<user>" or "reset:<user>". */
  attempts: defineTable({
    key: v.string(),
    failures: v.number(),
    lockedUntil: v.number(),
    lastAt: v.number(),
  }).index("by_key", ["key"]),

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
    .index("by_received", ["receivedAt"]),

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
  })
    .index("by_user", ["userId", "name"])
    .index("by_resend", ["resendId"]),

  /** One inbox per address on a verified domain. */
  addresses: defineTable({
    userId: v.id("users"),
    domainId: v.id("domains"),
    address: v.string(), // lowercase, full
    displayName: v.optional(v.string()),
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
  })
    .index("by_folder", ["userId", "folder", "lastMessageAt"])
    .index("by_address_folder", ["userId", "addressId", "folder", "lastMessageAt"])
    .index("by_unread", ["userId", "folder", "unread", "addressId"])
    .index("by_starred", ["userId", "starred", "lastMessageAt"])
    .index("by_sent", ["userId", "lastSentAt"])
    .index("by_subject", ["userId", "subjectKey", "lastMessageAt"])
    .index("by_trashed", ["trashedAt"]),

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
    auth: v.optional(v.object({ spf: v.optional(v.string()), dkim: v.optional(v.string()), dmarc: v.optional(v.string()) })),
    searchText: v.string(),
    hasAttachments: v.boolean(),
    // Denormalized from the thread so search can filter on them.
    folder,
    unread: v.boolean(),
    starred: v.boolean(),
  })
    .index("by_resend", ["resendId"])
    .index("by_message_id", ["userId", "messageId"])
    .index("by_thread", ["threadId", "date"])
    .index("by_user_date", ["userId", "date"])
    .searchIndex("search", { searchField: "searchText", filterFields: ["userId", "folder", "addressId", "hasAttachments"] }),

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
    .index("by_draft", ["draftId"])
    .index("by_copied", ["copiedFrom"]),

  /** Every received email id we've handled (stored or dropped), so webhooks and reconciliation never double up. */
  inboundSeen: defineTable({
    resendId: v.string(),
    userId: v.id("users"),
    outcome: v.string(), // stored | dropped | failed
    at: v.number(),
  }).index("by_resend", ["resendId"]),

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
  })
    .index("by_user", ["userId", "updatedAt"])
    .index("by_thread", ["threadId"]),

  /** Senders whose remote images always load. */
  imageAllow: defineTable({
    userId: v.id("users"),
    sender: v.string(),
  }).index("by_user", ["userId", "sender"]),
});
