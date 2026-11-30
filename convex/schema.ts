import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/** An AES-256-GCM ciphertext tagged with the key version that produced it. */
export const encrypted = v.object({ v: v.number(), iv: v.string(), ct: v.string() });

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
  }).index("by_svix", ["svixId"]),
});
