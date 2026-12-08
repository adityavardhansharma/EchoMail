// Shared inboxes: invite EchoMail users to an address. Mail stays with the owner and goes out through the
// owner's Resend connection. The team assigns threads, sets open / pending / done, leaves internal notes,
// and sees who is viewing or replying.
import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import { bodyOf } from "./lib/messages";
import { mutation } from "./functions";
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
    const inboxes = (
      await Promise.all(
        [...ids.entries()].map(async ([addressId, r]) => {
          const address = await ctx.db.get(addressId);
          if (!address) return null;
          const [openUndef, openExplicit, ownerName] = await Promise.all([
            ctx.db.query("threads").withIndex("by_address_team", (i) => i.eq("addressId", addressId).eq("teamStatus", undefined)).take(500),
            ctx.db.query("threads").withIndex("by_address_team", (i) => i.eq("addressId", addressId).eq("teamStatus", "open")).take(500),
            username(ctx, address.userId),
          ]);
          const open = [...openUndef, ...openExplicit].filter((t) => t.folder !== "trash" && t.folder !== "spam");
          const mineOpen = open.filter((t) => t.assigneeId === userId).length;
          return { addressId, address: address.address, role: r, owner: ownerName ?? "", open: open.length, mine: mineOpen };
        }),
      )
    ).filter((x): x is NonNullable<typeof x> => x !== null);
    const invites = [];
    for (const m of joined) {
      if (m.status !== "invited") continue;
      const address = await ctx.db.get(m.addressId);
      if (address) invites.push({ id: m._id, address: address.address, role: m.role, from: (await username(ctx, m.ownerId)) ?? "" });
    }
    return { inboxes: inboxes.sort((x, y) => x.address.localeCompare(y.address)), invites };
  },
});

// ---------- the shared view ----------

async function teamRow(ctx: QueryCtx, t: Doc<"threads">) {
  return { ...row(t), assignee: await username(ctx, t.assigneeId), assigneeId: t.assigneeId ?? null, teamStatus: t.teamStatus ?? "open" };
}

/** Threads in a shared inbox by status, or just the ones assigned to me. */
export const list = query({
  args: { sessionToken: v.string(), addressId: v.id("addresses"), view: v.union(teamStatus, v.literal("mine"), v.literal("unassigned")) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const access = await teamAccess(ctx, userId, a.addressId);
    if (!access) return null;
    const of = (s: "open" | "pending" | "done" | undefined) =>
      ctx.db.query("threads").withIndex("by_address_team", (i) => i.eq("addressId", a.addressId).eq("teamStatus", s)).order("desc").take(300);
    let ts: Doc<"threads">[];
    if (a.view === "open" || a.view === "mine" || a.view === "unassigned") ts = [...(await of(undefined)), ...(await of("open"))];
    else ts = await of(a.view);
    ts = ts.filter((t) => t.folder !== "trash" && t.folder !== "spam" && t.userId === access.ownerId);
    if (a.view === "mine") ts = ts.filter((t) => t.assigneeId === userId);
    if (a.view === "unassigned") ts = ts.filter((t) => !t.assigneeId);
    ts.sort((x, y) => y.lastMessageAt - x.lastMessageAt);
    const rows = await Promise.all(ts.slice(0, 200).map((t) => teamRow(ctx, t)));
    return { role: access.role, address: access.address.address, rows };
  },
});

/** Shared thread metadata without presence or heavy bodies (so 10s presence heartbeats never re-send bodies). */
export const threadMeta = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const found = await threadAccess(ctx, userId, a.threadId);
    if (!found?.access) return null;
    const { thread: t, access } = found;
    const [payload, notes, members, ownerName, assigneeName] = await Promise.all([
      threadPayload(ctx, t, { bodies: false, inlineSmallBodies: true }),
      ctx.db.query("threadNotes").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect(),
      ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", access.address._id)).collect(),
      username(ctx, access.address.userId),
      username(ctx, t.assigneeId),
    ]);
    const activeMembers = members.filter((m) => m.status === "active");
    const team = [
      { userId: access.address.userId, username: ownerName ?? "", role: "owner" as TeamRole },
      ...(await Promise.all(activeMembers.map(async (m) => ({ userId: m.userId, username: (await username(ctx, m.userId)) ?? "", role: m.role })))),
    ];
    return {
      ...payload,
      role: access.role,
      assignee: assigneeName,
      assigneeId: t.assigneeId ?? null,
      teamStatus: t.teamStatus ?? "open",
      team,
      me: userId,
      notes: await Promise.all(notes.map(async (n) => ({ id: n._id, author: (await username(ctx, n.authorId)) ?? "?", mine: n.authorId === userId, body: n.body, at: n.at }))),
    };
  },
});

/** Separate tiny live presence query so 10s heartbeats only transmit a few dozen bytes. */
export const presence = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const found = await threadAccess(ctx, userId, a.threadId);
    if (!found?.access) return [];
    const since = Date.now() - PRESENCE_MS;
    const here = await ctx.db.query("presence").withIndex("by_thread", (i) => i.eq("threadId", a.threadId).gt("at", since)).collect();
    return Promise.all(here.filter((p) => p.userId !== userId).map(async (p) => ({ username: (await username(ctx, p.userId)) ?? "?", state: p.state })));
  },
});

export const thread = query({
  args: { sessionToken: v.string(), threadId: v.id("threads") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const found = await threadAccess(ctx, userId, a.threadId);
    if (!found?.access) return null;
    const { thread: t, access } = found;
    const payload = await threadPayload(ctx, t);
    const notes = await ctx.db.query("threadNotes").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect();
    const since = Date.now() - PRESENCE_MS;
    const here = await ctx.db.query("presence").withIndex("by_thread", (i) => i.eq("threadId", t._id).gt("at", since)).collect();
    const team = [{ userId: access.address.userId, username: (await username(ctx, access.address.userId)) ?? "", role: "owner" as TeamRole }];
    for (const m of await ctx.db.query("inboxMembers").withIndex("by_address", (i) => i.eq("addressId", access.address._id)).collect()) {
      if (m.status === "active") team.push({ userId: m.userId, username: (await username(ctx, m.userId)) ?? "", role: m.role });
    }
    return {
      ...payload,
      role: access.role,
      assignee: await username(ctx, t.assigneeId),
      assigneeId: t.assigneeId ?? null,
      teamStatus: t.teamStatus ?? "open",
      team,
      me: userId,
      notes: await Promise.all(notes.map(async (n) => ({ id: n._id, author: (await username(ctx, n.authorId)) ?? "?", mine: n.authorId === userId, body: n.body, at: n.at }))),
      presence: await Promise.all(here.filter((p) => p.userId !== userId).map(async (p) => ({ username: (await username(ctx, p.userId)) ?? "?", state: p.state }))),
    };
  },
});

async function writable(ctx: QueryCtx, sessionToken: string, threadId: Id<"threads">) {
  const userId = await requireUser(ctx, sessionToken);
  const found = await threadAccess(ctx, userId, threadId);
  if (!found?.access) fail("That thread is gone.");
  if (found.access.role === "viewer") fail("Viewers can read and leave notes, not change threads.");
  return { userId, ...found, access: found.access };
}

export const assign = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), assigneeId: v.union(v.id("users"), v.null()) },
  handler: async (ctx, a) => {
    const { thread: t, access } = await writable(ctx, a.sessionToken, a.threadId);
    if (a.assigneeId) {
      const ok = a.assigneeId === access.address.userId || !!(await teamAccess(ctx, a.assigneeId, access.address._id));
      if (!ok) fail("That person isn't on this inbox.");
    }
    await ctx.db.patch(t._id, { assigneeId: a.assigneeId ?? undefined });
  },
});

export const setStatus = mutation({
  args: { sessionToken: v.string(), threadIds: v.array(v.id("threads")), status: teamStatus },
  handler: async (ctx, a) => {
    if (a.threadIds.length > 200) fail("Too many threads at once.");
    for (const id of a.threadIds) {
      const { thread: t } = await writable(ctx, a.sessionToken, id);
      await ctx.db.patch(t._id, { teamStatus: a.status === "open" ? undefined : a.status });
    }
  },
});

export const addNote = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), body: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const found = await threadAccess(ctx, userId, a.threadId);
    if (!found?.access) fail("That thread is gone.");
    const body = a.body.trim();
    if (!body) fail("Write something first.");
    if (body.length > 5000) fail("Notes can be up to 5,000 characters.");
    await ctx.db.insert("threadNotes", { threadId: a.threadId, ownerId: found.access.ownerId, authorId: userId, body, at: Date.now() });
  },
});

export const removeNote = mutation({
  args: { sessionToken: v.string(), noteId: v.id("threadNotes") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const n = await ctx.db.get(a.noteId);
    if (n && (n.authorId === userId || n.ownerId === userId)) await ctx.db.delete(n._id);
  },
});

/** Called every ~10 s while a shared thread is open, and while replying to it. */
export const heartbeat = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), state: v.union(v.literal("viewing"), v.literal("replying"), v.literal("gone")) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return;
    const existing = await ctx.db.query("presence").withIndex("by_user", (i) => i.eq("userId", userId).eq("threadId", a.threadId)).unique();
    if (a.state === "gone") {
      if (existing) await ctx.db.delete(existing._id);
      return;
    }
    if (!(await threadAccess(ctx, userId, a.threadId))?.access) return;
    const now = Date.now();
    if (existing) {
      // Skip writes that wouldn't change what anyone sees.
      if (existing.state !== a.state || now - existing.at > 8_000) await ctx.db.patch(existing._id, { state: a.state, at: now });
    } else await ctx.db.insert("presence", { threadId: a.threadId, userId, state: a.state, at: now });
    // Tidy up this thread's stale rows now and then.
    for (const p of await ctx.db.query("presence").withIndex("by_thread", (i) => i.eq("threadId", a.threadId).lt("at", now - 5 * 60_000)).take(20)) await ctx.db.delete(p._id);
  },
});

/** A member's reply from the shared address. The draft is theirs; it goes out through the owner's Resend. */
export const startReply = mutation({
  args: { sessionToken: v.string(), threadId: v.id("threads"), mode: v.union(v.literal("reply"), v.literal("replyAll"), v.literal("forward")) },
  handler: async (ctx, a): Promise<Id<"drafts">> => {
    const { userId, thread: t, access } = await writable(ctx, a.sessionToken, a.threadId);
    const msgs = await ctx.db.query("messages").withIndex("by_thread", (i) => i.eq("threadId", t._id)).order("desc").take(30);
    const m = msgs.find((x) => x.direction === "in") ?? msgs[0];
    if (!m) fail("That thread has no messages.");
    const existing = (await ctx.db.query("drafts").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect()).find((d) => d.userId === userId && d.mode === a.mode && !d.sending);
    if (existing) return existing._id;
    const fromLabel = m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address;
    const original = (await bodyOf(ctx, m)).text ?? m.snippet;
    let to = "";
    let cc = "";
    let subject = replySubject(m.subject);
    let body = `\n\n${quoteText({ fromLabel, date: m.date, text: original })}`;
    if (a.mode === "reply") to = (m.direction === "out" ? m.to : m.replyTo.length ? m.replyTo : [m.from]).map(formatAddress).join(", ");
    else if (a.mode === "replyAll") {
      const r = replyAllRecipients({ from: m.from, replyTo: m.replyTo, to: m.to, cc: m.cc, mine: [access.address.address] });
      to = r.to.map(formatAddress).join(", ");
      cc = r.cc.map(formatAddress).join(", ");
    } else {
      subject = forwardSubject(m.subject);
      body = `\n\n${forwardBlock({ from: m.from, to: m.to, date: m.date, subject: m.subject, text: original })}`;
    }
    return ctx.db.insert("drafts", {
      userId,
      mode: a.mode,
      threadId: t._id,
      replyToMessageId: m._id,
      fromAddressId: access.address._id,
      to,
      cc,
      bcc: "",
      subject,
      body: withSignature(body, undefined, access.address.signature),
      updatedAt: Date.now(),
    });
  },
});

/** Shared addresses this user may send from as a member (for the From picker). */
export const sendable = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const out = [];
    for (const m of await ctx.db.query("inboxMembers").withIndex("by_user", (i) => i.eq("userId", userId)).collect()) {
      if (m.status !== "active" || m.role !== "member") continue;
      const a = await ctx.db.get(m.addressId);
      const d = a ? await ctx.db.get(a.domainId) : null;
      if (a && d) out.push({ id: a._id, address: a.address, displayName: a.displayName ?? null, canSend: canSend(d), signature: a.signature ?? null });
    }
    return out;
  },
});
