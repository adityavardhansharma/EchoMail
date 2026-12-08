// Aliases: private addresses that deliver to an inbox and/or verified outside mailboxes,
// reverse aliases for replying from outside, and catch-all on a domain.
import { v } from "convex/values";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { kind as kindV } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { randomToken, sha256Hex } from "./lib/crypto";
import { addressesUnlocked, canReceive, canSend } from "./lib/domainState";
import { aliasLocalProblem, aliasQuota, checkLeak, labelFromLocal, randomAliasLocal, REVERSE_PREFIX } from "./lib/aliases";
import { domainOf, parseAddress } from "./lib/mail";
import { setListEntry } from "./people";

const MAX_ALIASES = 2000;

async function addressTaken(ctx: QueryCtx, address: string): Promise<boolean> {
  return !!(
    (await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", address)).first()) ||
    (await ctx.db.query("aliases").withIndex("by_address", (i) => i.eq("address", address)).first()) ||
    (await ctx.db.query("reverseAliases").withIndex("by_address", (i) => i.eq("address", address)).first())
  );
}

/** The domain new aliases go on: an alias subdomain if there is one, else any domain that receives. */
async function aliasDomain(ctx: QueryCtx, userId: Id<"users">, domainId?: Id<"domains">): Promise<Doc<"domains">> {
  if (domainId) {
    const d = await ctx.db.get(domainId);
    if (!d || d.userId !== userId) fail("That domain isn't in your account.");
    if (!addressesUnlocked(d)) fail(`Aliases on ${d.name} unlock once its DNS records verify.`);
    return d;
  }
  const all = (await ctx.db.query("domains").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).filter(addressesUnlocked);
  const pick = all.find((d) => d.forAliases && canReceive(d)) ?? all.find((d) => d.forAliases) ?? all.find(canReceive) ?? all[0];
  if (!pick) fail("Add and verify a domain first. A subdomain like relay.yourdomain.com keeps aliases apart.");
  return pick;
}

async function checkDestinations(ctx: QueryCtx, userId: Id<"users">, toAddressId: Id<"addresses"> | undefined, forwardTo: Id<"forwardDestinations">[]) {
  if (toAddressId) {
    const a = await ctx.db.get(toAddressId);
    if (!a || a.userId !== userId) fail("That inbox isn't yours.");
  }
  for (const id of forwardTo) {
    const d = await ctx.db.get(id);
    if (!d || d.userId !== userId) fail("That mailbox isn't on your list.");
    if (!d.verified) fail(`${d.email} hasn't confirmed yet. Open the link we sent there first.`);
  }
  if (!toAddressId && !forwardTo.length) fail("Pick where the alias delivers: an inbox, the Feed, or an outside mailbox.");
}

function formatAliasView(
  a: Doc<"aliases">,
  inboxMap: Map<string, Doc<"addresses">>,
  destMap: Map<string, Doc<"forwardDestinations">>,
) {
  const inbox = a.toAddressId ? inboxMap.get(a.toAddressId) ?? null : null;
  const outside = a.forwardTo
    .map((id) => destMap.get(id))
    .filter((d): d is Doc<"forwardDestinations"> => !!d)
    .map((d) => ({ id: d._id, email: d.email, verified: d.verified }));
  return {
    id: a._id,
    address: a.address,
    local: a.address.split("@")[0],
    domain: a.address.split("@")[1],
    kind: a.kind,
    label: a.label,
    note: a.note ?? null,
    on: a.status === "on",
    toAddressId: a.toAddressId ?? null,
    toAddress: inbox?.address ?? null,
    toKind: a.toKind ?? null,
    outside,
    received: a.received,
    forwarded: a.forwarded,
    replied: a.replied,
    sent: a.sent,
    blocked: a.blocked,
    quota: aliasQuota(a),
    lastAt: a.lastAt ?? null,
    trusted: a.trusted,
    leak: a.leak ?? null,
    createdAt: a.createdAt,
  };
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const [rawAliases, rawDomains, rawAddresses, rawDests] = await Promise.all([
      ctx.db.query("aliases").withIndex("by_user", (i) => i.eq("userId", userId)).order("desc").take(MAX_ALIASES),
      ctx.db.query("domains").withIndex("by_user", (i) => i.eq("userId", userId)).collect(),
      ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).collect(),
      ctx.db.query("forwardDestinations").withIndex("by_user", (i) => i.eq("userId", userId)).collect(),
    ]);
    const all = rawAliases.filter((x) => x.status !== "deleted");
    const domains = rawDomains.filter(addressesUnlocked);
    const inboxMap = new Map(rawAddresses.map((x) => [x._id as string, x]));
    const destMap = new Map(rawDests.map((x) => [x._id as string, x]));
    const preferred = domains.find((d) => d.forAliases && canReceive(d)) ?? domains.find((d) => d.forAliases) ?? domains.find(canReceive) ?? domains[0] ?? null;
    return {
      aliases: all.map((x) => formatAliasView(x, inboxMap, destMap)),
      domain: preferred ? { id: preferred._id, name: preferred.name, forAliases: !!preferred.forAliases, catchAll: !!preferred.catchAll } : null,
      domains: domains.map((d) => ({ id: d._id, name: d.name, forAliases: !!d.forAliases })),
      blocked: all.reduce((s, x) => s + x.blocked, 0),
      on: all.filter((x) => x.status === "on").length,
      off: all.filter((x) => x.status === "off").length,
    };
  },
});

/** How many aliases are on, for the sidebar: O(1) via userCounters.aliasesOn (fallback scan until backfilled). */
export const onCount = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return 0;
    const c = await ctx.db.query("userCounters").withIndex("by_user", (i) => i.eq("userId", userId)).unique();
    if (c && c.aliasesOn !== undefined && !c.building) return c.aliasesOn;
    return (await ctx.db.query("aliases").withIndex("by_user_status", (i) => i.eq("userId", userId).eq("status", "on")).take(MAX_ALIASES)).length;
  },
});

/** Aliases you can send from (the From picker). */
export const sendable = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    const [all, domains] = await Promise.all([
      ctx.db.query("aliases").withIndex("by_user_status", (i) => i.eq("userId", userId).eq("status", "on")).take(MAX_ALIASES),
      ctx.db.query("domains").withIndex("by_user", (i) => i.eq("userId", userId)).collect(),
    ]);
    const canSendByDomain = new Map(domains.map((d) => [d._id as string, canSend(d)]));
    return all.map((x) => ({
      id: x._id,
      address: x.address,
      label: x.label,
      canSend: canSendByDomain.get(x.domainId) ?? false,
    }));
  },
});

/** A fresh random name, checked to be free (shown before creating). */
export const suggestName = query({
  args: { sessionToken: v.string(), domainId: v.optional(v.id("domains")), seed: v.number() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const d = await aliasDomain(ctx, userId, a.domainId);
    // Deterministic per seed (queries can't use randomness), seeded from the app.
    let x = a.seed >>> 0 || 1;
    const rand = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    for (let i = 0; i < 20; i++) {
      const address = `${randomAliasLocal(rand)}@${d.name}`;
      if (!(await addressTaken(ctx, address))) return { address, domainId: d._id, domain: d.name };
    }
    return null;
  },
});

export const create = mutation({
  args: {
    sessionToken: v.string(),
    domainId: v.optional(v.id("domains")),
    local: v.optional(v.string()), // custom name; omitted = random
    suggested: v.optional(v.boolean()), // `local` came from suggestName, so it's still a random alias
    label: v.string(),
    note: v.optional(v.string()),
    toAddressId: v.optional(v.id("addresses")),
    toKind: v.optional(kindV),
    forwardTo: v.optional(v.array(v.id("forwardDestinations"))),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await aliasDomain(ctx, userId, a.domainId);
    const count = (await ctx.db.query("aliases").withIndex("by_user", (i) => i.eq("userId", userId)).take(MAX_ALIASES + 1)).length;
    if (count >= MAX_ALIASES) fail(`${MAX_ALIASES} aliases is the limit.`);
    const forwardTo = a.forwardTo ?? [];
    let toAddressId = a.toAddressId;
    if (!toAddressId && !forwardTo.length) toAddressId = (await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).first())?._id;
    await checkDestinations(ctx, userId, toAddressId, forwardTo);
    let address: string;
    if (a.local !== undefined) {
      const local = a.local.trim().toLowerCase();
      const problem = aliasLocalProblem(local);
      if (problem) fail(problem);
      address = `${local}@${d.name}`;
      if (await addressTaken(ctx, address)) fail(`${address} is taken.`);
    } else {
      // Mutations are deterministic, so derive the random name from time and count.
      let x = (Date.now() ^ (count * 2654435761)) >>> 0;
      const rand = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
      address = "";
      for (let i = 0; i < 30 && !address; i++) {
        const candidate = `${randomAliasLocal(rand)}@${d.name}`;
        if (!(await addressTaken(ctx, candidate))) address = candidate;
      }
      if (!address) fail("Couldn't find a free name. Try a custom one.");
    }
    const label = a.label.trim().slice(0, 80) || "Untitled";
    const id = await ctx.db.insert("aliases", {
      userId,
      domainId: d._id,
      address,
      kind: a.local !== undefined && !a.suggested ? "custom" : "random",
      label,
      note: a.note?.trim().slice(0, 500) || undefined,
      status: "on",
      toAddressId,
      toKind: a.toKind,
      forwardTo,
      received: 0,
      forwarded: 0,
      replied: 0,
      sent: 0,
      blocked: 0,
      trusted: [],
      createdAt: Date.now(),
    });
    return { id, address };
  },
});

async function owned(ctx: MutationCtx, userId: Id<"users">, id: Id<"aliases">) {
  const a = await ctx.db.get(id);
  if (!a || a.userId !== userId || a.status === "deleted") fail("That alias is gone.");
  return a;
}

export const update = mutation({
  args: {
    sessionToken: v.string(),
    id: v.id("aliases"),
    label: v.optional(v.string()),
    note: v.optional(v.string()),
    on: v.optional(v.boolean()),
    toAddressId: v.optional(v.union(v.id("addresses"), v.null())),
    toKind: v.optional(v.union(kindV, v.null())),
    forwardTo: v.optional(v.array(v.id("forwardDestinations"))),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const al = await owned(ctx, userId, a.id);
    const toAddressId = a.toAddressId === undefined ? al.toAddressId : (a.toAddressId ?? undefined);
    const forwardTo = a.forwardTo ?? al.forwardTo;
    if (a.toAddressId !== undefined || a.forwardTo !== undefined) await checkDestinations(ctx, userId, toAddressId, forwardTo);
    await ctx.db.patch(al._id, {
      ...(a.label !== undefined ? { label: a.label.trim().slice(0, 80) || al.label } : {}),
      ...(a.note !== undefined ? { note: a.note.trim().slice(0, 500) || undefined } : {}),
      ...(a.on !== undefined ? { status: a.on ? ("on" as const) : ("off" as const) } : {}),
      toAddressId,
      ...(a.toKind !== undefined ? { toKind: a.toKind ?? undefined } : {}),
      forwardTo,
    });
  },
});

/** Permanent: the address stays blocked forever and is never handed out again. Mail already received stays. */
export const remove = mutation({
  args: { sessionToken: v.string(), id: v.id("aliases") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const al = await owned(ctx, userId, a.id);
    await ctx.db.patch(al._id, { status: "deleted", forwardTo: [], toAddressId: undefined, note: undefined });
    for (const r of await ctx.db.query("reverseAliases").withIndex("by_alias_contact", (i) => i.eq("aliasId", al._id)).collect()) await ctx.db.delete(r._id);
  },
});

/** "It's fine": these senders are expected; clears the leak warning. */
export const trustLeak = mutation({
  args: { sessionToken: v.string(), id: v.id("aliases") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const al = await owned(ctx, userId, a.id);
    await ctx.db.patch(al._id, { trusted: [...new Set([...al.trusted, ...(al.leak?.domains ?? [])])], leak: undefined });
  },
});

/** Block the unexpected senders from a leak warning without disabling the alias. */
export const blockLeak = mutation({
  args: { sessionToken: v.string(), id: v.id("aliases") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const al = await owned(ctx, userId, a.id);
    for (const sender of al.leak?.senders ?? []) {
      await setListEntry(ctx, userId, sender, "block");
    }
    await ctx.db.patch(al._id, { leak: undefined });
  },
});

// ---------- outside mailboxes ----------

export const destinations = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return [];
    return (await ctx.db.query("forwardDestinations").withIndex("by_user", (i) => i.eq("userId", userId)).collect()).map((d) => ({
      id: d._id,
      email: d.email,
      verified: d.verified,
      sentAt: d.sentAt ?? null,
    }));
  },
});

export const addDestination = mutation({
  args: { sessionToken: v.string(), email: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const email = parseAddress(a.email)?.address;
    if (!email) fail("That isn't an email address.");
    const mine = await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", email)).first();
    if (mine) fail("That's already one of your EchoMail inboxes. Pick it as the inbox instead.");
    if (await ctx.db.query("aliases").withIndex("by_address", (i) => i.eq("address", email)).first()) fail("An alias can't forward to another alias.");
    const all = await ctx.db.query("forwardDestinations").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    const existing = all.find((d) => d.email === email);
    if (existing?.verified) return existing._id;
    if (all.length >= 20) fail("Twenty outside mailboxes is the limit.");
    if (existing?.sentAt && Date.now() - existing.sentAt < 60_000) fail("We just sent a link there. Give it a minute.");
    const id = existing?._id ?? (await ctx.db.insert("forwardDestinations", { userId, email, verified: false }));
    await ctx.scheduler.runAfter(0, internal.aliasActions.sendVerification, { destinationId: id });
    return id;
  },
});

export const removeDestination = mutation({
  args: { sessionToken: v.string(), id: v.id("forwardDestinations") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await ctx.db.get(a.id);
    if (!d || d.userId !== userId) return;
    for (const al of await ctx.db.query("aliases").withIndex("by_user", (i) => i.eq("userId", userId)).collect()) {
      if (!al.forwardTo.includes(d._id)) continue;
      const forwardTo = al.forwardTo.filter((x) => x !== d._id);
      // Never leave an alias with nowhere to go: fall back to the first inbox.
      const toAddressId = al.toAddressId ?? (forwardTo.length ? undefined : (await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).first())?._id);
      await ctx.db.patch(al._id, { forwardTo, toAddressId });
    }
    await ctx.db.delete(d._id);
  },
});

// ---------- domains: alias subdomain and catch-all ----------

export const setDomainOptions = mutation({
  args: { sessionToken: v.string(), domainId: v.id("domains"), forAliases: v.optional(v.boolean()), catchAll: v.optional(v.boolean()), catchAllTo: v.optional(v.id("addresses")) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const d = await ctx.db.get(a.domainId);
    if (!d || d.userId !== userId) fail("That domain isn't in your account.");
    let catchAllTo = a.catchAllTo ?? d.catchAllTo;
    if (a.catchAll && !catchAllTo) catchAllTo = (await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", userId)).first())?._id;
    if (a.catchAll && !catchAllTo) fail("Create an inbox first, so catch-all aliases have somewhere to deliver.");
    if (catchAllTo) {
      const to = await ctx.db.get(catchAllTo);
      if (!to || to.userId !== userId) fail("That inbox isn't yours.");
    }
    await ctx.db.patch(d._id, {
      ...(a.forAliases !== undefined ? { forAliases: a.forAliases } : {}),
      ...(a.catchAll !== undefined ? { catchAll: a.catchAll } : {}),
      catchAllTo,
    });
  },
});

// ---------- ingest routing (internal) ----------

export type Route =
  | { type: "address"; addressId: Id<"addresses">; address: string }
  | { type: "alias"; aliasId: Id<"aliases">; address: string; toAddressId: Id<"addresses"> | null; toKind: string | null; forwardTo: string[]; created: boolean }
  | { type: "reverse"; reverseId: Id<"reverseAliases">; aliasId: Id<"aliases">; aliasAddress: string; contact: string; contactName: string | null; lastMessageId: string | null; destinations: string[] }
  | { type: "blocked"; aliasId: Id<"aliases">; address: string }
  | null;

/** Which of the user's addresses, aliases or reverse aliases a message is for. Catch-all creates the alias. */
export const route = internalMutation({
  args: { userId: v.id("users"), candidates: v.array(v.string()) },
  handler: async (ctx, { userId, candidates }): Promise<Route> => {
    const seen = new Set<string>();
    const list = candidates.map((c) => c.toLowerCase()).filter((c) => c.includes("@") && !seen.has(c) && seen.add(c));
    // Aliases first (saving any blocked match), then real inboxes; a block wins if no real inbox is in the envelope.
    const aliasRoute = async (al: Doc<"aliases">, created: boolean): Promise<Route> => {
      if (al.status !== "on") return { type: "blocked", aliasId: al._id, address: al.address };
      const forwardTo: string[] = [];
      for (const id of al.forwardTo) {
        const d = await ctx.db.get(id);
        if (d?.verified) forwardTo.push(d.email);
      }
      return { type: "alias", aliasId: al._id, address: al.address, toAddressId: al.toAddressId ?? null, toKind: al.toKind ?? null, forwardTo, created };
    };
    let blocked: Route = null;
    for (const c of list) {
      const al = await ctx.db.query("aliases").withIndex("by_address", (i) => i.eq("address", c)).first();
      if (al && al.userId === userId) {
        if (al.status === "on") return aliasRoute(al, false);
        blocked ??= { type: "blocked", aliasId: al._id, address: al.address };
      }
    }
    for (const c of list) {
      const a = await ctx.db.query("addresses").withIndex("by_address", (i) => i.eq("address", c)).first();
      if (a && a.userId === userId) return { type: "address", addressId: a._id, address: a.address };
    }
    if (blocked) return blocked;
    for (const c of list) {
      if (!c.startsWith(REVERSE_PREFIX)) continue;
      const r = await ctx.db.query("reverseAliases").withIndex("by_address", (i) => i.eq("address", c)).first();
      if (!r || r.userId !== userId) continue;
      const al = await ctx.db.get(r.aliasId);
      if (!al || al.status !== "on") return al ? { type: "blocked", aliasId: al._id, address: c } : null;
      const destinations = [];
      for (const id of al.forwardTo) {
        const d = await ctx.db.get(id);
        if (d?.verified) destinations.push(d.email);
      }
      return { type: "reverse", reverseId: r._id, aliasId: al._id, aliasAddress: al.address, contact: r.contact, contactName: r.contactName ?? null, lastMessageId: r.lastMessageId ?? null, destinations };
    }
    for (const c of list) {
      const dom = await ctx.db.query("domains").withIndex("by_user", (i) => i.eq("userId", userId).eq("name", domainOf(c))).first();
      if (!dom?.catchAll || !dom.catchAllTo) continue;
      const local = c.split("@")[0];
      if (aliasLocalProblem(local)) continue; // also skips the reserved reverse prefix
      const id = await ctx.db.insert("aliases", {
        userId,
        domainId: dom._id,
        address: c,
        kind: "catchall",
        label: labelFromLocal(local),
        status: "on",
        toAddressId: dom.catchAllTo,
        forwardTo: [],
        received: 0,
        forwarded: 0,
        replied: 0,
        sent: 0,
        blocked: 0,
        trusted: [],
        createdAt: Date.now(),
      });
      return aliasRoute((await ctx.db.get(id))!, true);
    }
    return null;
  },
});

/** Counts a delivery and checks for a leak. */
/** Alias stats for one received message (and leak detection). Shared by recordInbound and the inbound queue. */
export async function applyAliasInbound(ctx: MutationCtx, a: { aliasId: Id<"aliases">; sender: string; forwarded: number }): Promise<void> {
  const al = await ctx.db.get(a.aliasId);
  if (!al) return;
  const now = Date.now();
  const l = checkLeak({ trusted: al.trusted, leak: al.leak ?? null, senderAddress: a.sender, at: now });
  await ctx.db.patch(al._id, { received: al.received + 1, forwarded: al.forwarded + a.forwarded, lastAt: now, trusted: l.trusted, leak: l.leak ?? undefined });
}

export const recordInbound = internalMutation({
  args: { aliasId: v.id("aliases"), sender: v.string(), forwarded: v.number() },
  handler: (ctx, a) => applyAliasInbound(ctx, a),
});

export const recordCount = internalMutation({
  args: { aliasId: v.id("aliases"), field: v.union(v.literal("blocked"), v.literal("replied"), v.literal("sent")) },
  handler: async (ctx, a) => {
    const al = await ctx.db.get(a.aliasId);
    if (al) await ctx.db.patch(al._id, { [a.field]: al[a.field] + 1, lastAt: Date.now() });
  },
});

/** The reverse alias for (alias, outside sender), made on first use, plus the alias's one-click disable token. */
export const reverseFor = internalMutation({
  args: {
    aliasId: v.id("aliases"),
    contact: v.string(),
    contactName: v.optional(v.string()),
    messageId: v.optional(v.string()),
    candidates: v.array(v.string()),
    disableTokenHash: v.string(),
  },
  handler: async (ctx, a) => {
    const al = await ctx.db.get(a.aliasId);
    if (!al) throw new Error("No alias.");
    await ctx.db.patch(al._id, { disableTokenHash: a.disableTokenHash, disableToken: undefined });
    const contact = a.contact.toLowerCase();
    const existing = await ctx.db.query("reverseAliases").withIndex("by_alias_contact", (i) => i.eq("aliasId", al._id).eq("contact", contact)).first();
    if (existing) {
      await ctx.db.patch(existing._id, { lastMessageId: a.messageId ?? existing.lastMessageId, contactName: a.contactName ?? existing.contactName });
      return { address: existing.address };
    }
    const domain = al.address.split("@")[1];
    for (const local of a.candidates) {
      if (!local.startsWith(REVERSE_PREFIX)) continue;
      const address = `${local}@${domain}`;
      if (await addressTaken(ctx, address)) continue;
      await ctx.db.insert("reverseAliases", { userId: al.userId, aliasId: al._id, address, contact, contactName: a.contactName, lastMessageId: a.messageId, createdAt: Date.now() });
      return { address };
    }
    throw new Error("Couldn't make a reverse alias.");
  },
});

export const disableByToken = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const hash = await sha256Hex(token);
    const al =
      (await ctx.db.query("aliases").withIndex("by_disable_hash", (i) => i.eq("disableTokenHash", hash)).first()) ??
      (await ctx.db.query("aliases").withIndex("by_disable_token", (i) => i.eq("disableToken", token)).first());
    if (!al || al.status === "deleted") return null;
    await ctx.db.patch(al._id, { status: "off" });
    return al.address;
  },
});

export const migrateDisableTokens = internalMutation({
  args: {},
  handler: async (ctx) => {
    let migrated = 0;
    for (const al of await ctx.db.query("aliases").collect()) {
      if (al.disableToken && !al.disableTokenHash) {
        await ctx.db.patch(al._id, { disableTokenHash: await sha256Hex(al.disableToken), disableToken: undefined });
        migrated++;
      }
    }
    return { migrated };
  },
});

export const destinationForAction = internalQuery({
  args: { id: v.id("forwardDestinations") },
  handler: async (ctx, { id }) => {
    const d = await ctx.db.get(id);
    if (!d) return null;
    const addresses = await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", d.userId)).collect();
    let from: string | null = null;
    for (const x of addresses) {
      const dom = await ctx.db.get(x.domainId);
      if (dom && canSend(dom)) {
        from = `no-reply@${dom.name}`;
        break;
      }
    }
    return { email: d.email, userId: d.userId, verified: d.verified, from };
  },
});

export const setDestinationToken = internalMutation({
  args: { id: v.id("forwardDestinations"), tokenHash: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.patch(a.id, { tokenHash: a.tokenHash, sentAt: Date.now() });
  },
});

export const verifyDestination = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, a) => {
    const d = await ctx.db.query("forwardDestinations").withIndex("by_token", (i) => i.eq("tokenHash", a.tokenHash)).first();
    if (!d) return null;
    if (d.sentAt && Date.now() - d.sentAt > 7 * 86_400_000) return null;
    await ctx.db.patch(d._id, { verified: true, verifiedAt: Date.now(), tokenHash: undefined });
    return d.email;
  },
});
