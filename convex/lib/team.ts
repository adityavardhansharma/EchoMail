// Shared inbox access: the owner of an address, or someone they invited who accepted.
import type { QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

export type TeamRole = "owner" | "member" | "viewer";
export type Access = { role: TeamRole; ownerId: Id<"users">; address: Doc<"addresses"> };

export async function teamAccess(ctx: QueryCtx, userId: Id<"users">, addressId: Id<"addresses"> | undefined | null): Promise<Access | null> {
  if (!addressId) return null;
  const address = await ctx.db.get(addressId);
  if (!address) return null;
  if (address.userId === userId) return { role: "owner", ownerId: address.userId, address };
  const m = await ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", addressId).eq("userId", userId)).unique();
  return m && m.status === "active" ? { role: m.role, ownerId: address.userId, address } : null;
}

/** May this user write from (send as) the address? Owners and members, not viewers. */
export async function canWriteFrom(ctx: QueryCtx, userId: Id<"users">, addressId: Id<"addresses">): Promise<Access | null> {
  const a = await teamAccess(ctx, userId, addressId);
  return a && a.role !== "viewer" ? a : null;
}

/** A thread the user can see through a shared inbox (or owns). */
export async function threadAccess(ctx: QueryCtx, userId: Id<"users">, threadId: Id<"threads">): Promise<{ thread: Doc<"threads">; access: Access | null } | null> {
  const t = await ctx.db.get(threadId);
  if (!t) return null;
  if (t.userId === userId) return { thread: t, access: await teamAccess(ctx, userId, t.addressId) };
  const access = await teamAccess(ctx, userId, t.addressId);
  return access ? { thread: t, access } : null;
}
