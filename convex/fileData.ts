import { canSend } from "./lib/domainState";
import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { bodyOf } from "./lib/messages";
import { internalMutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { teamAccess } from "./lib/team";

/** Own files, or files on mail in a shared inbox the user belongs to. */
export async function canRead(ctx: QueryCtx, userId: Id<"users">, ownerId: Id<"users">, messageId: Id<"messages"> | undefined): Promise<boolean> {
  if (ownerId === userId) return true;
  const m: Doc<"messages"> | null = messageId ? await ctx.db.get(messageId) : null;
  return !!m && !!(await teamAccess(ctx, userId, m.addressId));
}

export const ownedAttachments = internalQuery({
  args: { userId: v.id("users"), ids: v.array(v.id("attachments")) },
  handler: async (ctx, { userId, ids }) => {
    const rows = await Promise.all(
      ids.map(async (id) => {
        const a = await ctx.db.get(id);
        if (a && a.status === "stored" && (await canRead(ctx, userId, a.userId, a.messageId))) {
          return { id: a._id, filename: a.filename, blob: a.blob ?? null };
        }
        return null;
      }),
    );
    return rows.filter((x): x is NonNullable<typeof x> => x !== null);
  },
});

export const bodyBlob = internalQuery({
  args: { userId: v.id("users"), messageId: v.id("messages") },
  handler: async (ctx, { userId, messageId }) => {
    const m = await ctx.db.get(messageId);
    return m && (await canRead(ctx, userId, m.userId, m._id)) ? (m.bodyBlob ?? null) : null;
  },
});

/** What mailActions needs to act on a message: the message, its files, and an address to send from. */
export const messageForAction = internalQuery({
  args: { messageId: v.id("messages"), userId: v.optional(v.id("users")) },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.messageId);
    if (!m || (a.userId && m.userId !== a.userId)) return null;
    const mine = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", m.userId)).collect();
    const addrDoc = mine.find((x) => x._id === m.addressId) ?? mine.find((x) => x.address === m.recipientAddress) ?? null;
    const sendable = [];
    for (const x of addrDoc ? [addrDoc, ...mine.filter((y) => y._id !== addrDoc._id)] : mine) {
      const d = await ctx.db.get(x.domainId);
      if (d && canSend(d)) sendable.push({ id: x._id, address: x.address, displayName: x.displayName ?? null });
    }
    const atts = await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect();
    const body = await bodyOf(ctx, m);
    return {
      message: { ...m, text: body.text ?? undefined, html: body.html ?? undefined },
      from: sendable[0] ?? null,
      attachments: atts.filter((x) => !x.inline && x.status === "stored").map((x) => ({ filename: x.filename, contentType: x.contentType, blob: x.blob ?? null })),
    };
  },
});

export const markUnsubscribed = internalMutation({
  args: { messageId: v.id("messages") },
  handler: async (ctx, { messageId }) => {
    await ctx.db.patch(messageId, { unsubscribedAt: Date.now() });
  },
});

export const setInviteResponse = internalMutation({
  args: { messageId: v.id("messages"), response: v.string() },
  handler: async (ctx, { messageId, response }) => {
    const m = await ctx.db.get(messageId);
    if (m?.invite) await ctx.db.patch(messageId, { invite: { ...m.invite, response } });
  },
});
