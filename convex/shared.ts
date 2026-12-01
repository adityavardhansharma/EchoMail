// Shared inboxes: invite EchoMail users to an address. Mail stays with the owner and goes out through the
// owner's Resend connection. The team assigns threads, sets open / pending / done, leaves internal notes,
// and sees who is viewing or replying.
import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { teamAccess, threadAccess, type TeamRole } from "./lib/team";
import { row, threadPayload } from "./mail";
import { forwardBlock, forwardSubject, formatAddress, quoteText, replyAllRecipients, replySubject } from "./lib/mail";
import { withSignature } from "./lib/templates";
import { canSend } from "./lib/domainState";

const role = v.union(v.literal("member"), v.literal("viewer"));
const teamStatus = v.union(v.literal("open"), v.literal("pending"), v.literal("done"));
export const PRESENCE_MS = 30_000;

async function username(ctx: QueryCtx, id: Id<"users"> | undefined) {
  return id ? ((await ctx.db.get(id))?.username ?? null) : null;
}

async function ownedAddress(ctx: QueryCtx, userId: Id<"users">, addressId: Id<"addresses">) {
  const a = await ctx.db.get(addressId);
  if (!a || a.userId !== userId) fail("Only the owner of this address can do that.");
  return a;
}

// ---------- membership ----------

/** Owner: everyone invited to an address. */
export const members = query({
  args: { sessionToken: v.string(), addressId: v.id("addresses") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const access = await teamAccess(ctx, userId, a.addressId);
    if (!access) return [];
    const rows = await ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", a.addressId)).collect();
    return Promise.all(rows.map(async (m) => ({ id: m._id, userId: m.userId, username: (await username(ctx, m.userId)) ?? "?", role: m.role, status: m.status, invitedAt: m.invitedAt })));
  },
});

export const invite = mutation({
  args: { sessionToken: v.string(), addressId: v.id("addresses"), username: v.string(), role },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const address = await ownedAddress(ctx, userId, a.addressId);
    const name = a.username.trim().toLowerCase().replace(/^@/, "");
    const other = await ctx.db.query("users").withIndex("by_username", (i) => i.eq("username", name)).unique();
    if (!other || other.deleting) fail(`No EchoMail user is called “${name}”.`);
    if (other._id === userId) fail("You already own this inbox.");
    const existing = await ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", address._id).eq("userId", other._id)).unique();
    if (existing) {
      await ctx.db.patch(existing._id, { role: a.role });
      return existing._id;
    }
    const count = (await ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", address._id)).collect()).length;
    if (count >= 50) fail("Fifty people per shared inbox is the limit.");
    return ctx.db.insert("inboxMembers", { addressId: address._id, ownerId: userId, userId: other._id, role: a.role, status: "invited", invitedAt: Date.now() });
  },
});

export const setRole = mutation({
  args: { sessionToken: v.string(), memberId: v.id("inboxMembers"), role },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const m = await ctx.db.get(a.memberId);
    if (!m || m.ownerId !== userId) fail("Only the owner can change roles.");
    await ctx.db.patch(m._id, { role: a.role });
  },
});

/** Owner removes someone, or a member leaves. Their assignments go back to nobody. */
export const removeMember = mutation({
  args: { sessionToken: v.string(), memberId: v.id("inboxMembers") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const m = await ctx.db.get(a.memberId);
    if (!m || (m.ownerId !== userId && m.userId !== userId)) fail("That membership is gone.");
    const assigned = await ctx.db.query("threads").withIndex("by_address_team", (i) => i.eq("addressId", m.addressId)).take(2000);
    for (const t of assigned) if (t.assigneeId === m.userId) await ctx.db.patch(t._id, { assigneeId: undefined });
    await ctx.db.delete(m._id);
  },
});

export const respond = mutation({
  args: { sessionToken: v.string(), memberId: v.id("inboxMembers"), accept: v.boolean() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const m = await ctx.db.get(a.memberId);
    if (!m || m.userId !== userId) fail("That invite is gone.");
    if (a.accept) await ctx.db.patch(m._id, { status: "active", joinedAt: Date.now() });
    else await ctx.db.delete(m._id);
  },
});

/** The sidebar: shared inboxes I own (with at least one member) or joined, plus invites waiting for me. */
export const mine = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return { inboxes: [], invites: [] };
    const joined = await ctx.db.query("inboxMembers").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const owned = await ctx.db.query("inboxMembers").withIndex("by_owner", (i) => i.eq("ownerId", userId)).collect();
    const ids = new Map<Id<"addresses">, TeamRole>();
    for (const m of owned) ids.set(m.addressId, "owner");
    for (const m of joined) if (m.status === "active") ids.set(m.addressId, m.role);
    const inboxes = [];
    for (const [addressId, r] of ids) {
      const address = await ctx.db.get(addressId);
      if (!address) continue;
      const open = await ctx.db.query("threads").withIndex("by_address_team", (i) => i.eq("addressId", addressId).eq("teamStatus", undefined)).take(500);
      const mineOpen = open.filter((t) => t.assigneeId === userId && t.folder !== "trash" && t.folder !== "spam").length;
      inboxes.push({ addressId, address: address.address, role: r, owner: (await username(ctx, address.userId)) ?? "", open: open.filter((t) => t.folder !== "trash" && t.folder !== "spam").length, mine: mineOpen });
    }
    const invites = [];
    for (const m of joined) {
      if (m.status !== "invited") continue;
      const address = await ctx.db.get(m.addressId);
      if (address) invites.push({ id: m._id, address: address.address, role: m.role, from: (await username(ctx, m.ownerId)) ?? "" });
    }
    return { inboxes: inboxes.sort((x, y) => x.address.localeCompare(y.address)), invites };
  },
});
