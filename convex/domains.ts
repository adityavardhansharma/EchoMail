// Domains as Resend reports them, plus the addresses (inboxes) on each.
import { v } from "convex/values";
import { internalQuery, query } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { dnsRecord, viewMode } from "./schema";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { cancelForAddress, startRun } from "./history";
import { addressesUnlocked, canReceive, canSend, localPartProblem, recordsVerified } from "./lib/domainState";

export const resendDomainArg = v.object({
  id: v.string(),
  name: v.string(),
  status: v.string(),
  region: v.string(),
  sending: v.boolean(),
  receiving: v.boolean(),
  records: v.array(dnsRecord),
});

function view(d: Doc<"domains">, addresses: Doc<"addresses">[]) {
  return {
    id: d._id,
    name: d.name,
    region: d.region,
    status: d.status,
    records: d.records,
    checkedAt: d.checkedAt,
    canReceive: canReceive(d),
    canSend: canSend(d),
    unlocked: addressesUnlocked(d),
    progress: recordsVerified(d),
    forAliases: !!d.forAliases,
    catchAll: !!d.catchAll,
    catchAllTo: d.catchAllTo ?? null,
    addresses: addresses.map((a) => ({ id: a._id, address: a.address, displayName: a.displayName ?? null })),
  };
}

export const list = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const domains = await ctx.db.query("domains").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    return Promise.all(
      domains.map(async (d) => view(d, await ctx.db.query("addresses").withIndex("by_domain", (q) => q.eq("domainId", d._id)).collect())),
    );
  },
});

/** Every address the user can send from, for the From picker and the sidebar. */
export const addresses = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const all = await ctx.db.query("addresses").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    // Each domain read once, all at the same time (addresses share a few domains).
    const ids = [...new Set(all.map((a) => a.domainId))];
    const docs = new Map((await Promise.all(ids.map((id) => ctx.db.get(id)))).map((d, i) => [ids[i], d]));
    const out = [];
    for (const a of all) {
      const d = docs.get(a.domainId);
      out.push({
        id: a._id,
        address: a.address,
        displayName: a.displayName ?? null,
        canSend: d ? canSend(d) : false,
        signature: a.signature ?? null,
        screener: a.screener ?? null,
        viewMode: a.viewMode ?? null,
      });
    }
    return out;
  },
});

export const createAddress = mutation({
  args: { sessionToken: v.string(), domainId: v.id("domains"), localPart: v.string(), displayName: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const domain = await ctx.db.get(a.domainId);
    if (!domain || domain.userId !== userId) fail("That domain isn't in your account.");
    if (!addressesUnlocked(domain)) fail(`Addresses on ${domain.name} unlock once its DNS records verify.`);
    const local = a.localPart.trim().toLowerCase();
    const problem = localPartProblem(local);
    if (problem) fail(problem);
    const address = `${local}@${domain.name}`;
    const taken = await ctx.db.query("addresses").withIndex("by_address", (q) => q.eq("address", address)).first();
    if (taken) fail(taken.userId === userId ? `${address} already exists.` : `${address} belongs to another account.`);
    const displayName = a.displayName?.trim().slice(0, 80) || undefined;
    const id = await ctx.db.insert("addresses", { userId, domainId: domain._id, address, displayName, createdAt: Date.now() });
    // Mail Resend already has for this address (from before EchoMail, or dropped while it didn't exist) comes over.
    await startRun(ctx, userId, (await ctx.db.get(id))!, "auto");
    return id;
  },
});

/** Name on sent mail, signature, and per-inbox overrides (Screener, view). */
export const updateAddress = mutation({
  args: {
    sessionToken: v.string(),
    addressId: v.id("addresses"),
    displayName: v.optional(v.string()),
    signature: v.optional(v.string()),
    screener: v.optional(v.union(v.boolean(), v.null())),
    viewMode: v.optional(v.union(viewMode, v.null())),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const addr = await ctx.db.get(a.addressId);
    if (!addr || addr.userId !== userId) fail("That address isn't yours.");
    if ((a.signature?.length ?? 0) > 4000) fail("Keep the signature under 4,000 characters.");
    await ctx.db.patch(addr._id, {
      ...(a.displayName !== undefined ? { displayName: a.displayName.trim().slice(0, 80) || undefined } : {}),
      ...(a.signature !== undefined ? { signature: a.signature.replace(/\s+$/, "") || undefined } : {}),
      ...(a.screener !== undefined ? { screener: a.screener ?? undefined } : {}),
      ...(a.viewMode !== undefined ? { viewMode: a.viewMode ?? undefined } : {}),
    });
  },
});

export const renameAddress = mutation({
  args: { sessionToken: v.string(), addressId: v.id("addresses"), displayName: v.string() },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const addr = await ctx.db.get(a.addressId);
    if (!addr || addr.userId !== userId) fail("That address isn't yours.");
    await ctx.db.patch(addr._id, { displayName: a.displayName.trim().slice(0, 80) || undefined });
  },
});

/** Removes the inbox. Its mail stays in All Inboxes; new mail to it is no longer accepted. */
export const removeAddress = mutation({
  args: { sessionToken: v.string(), addressId: v.id("addresses") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const addr = await ctx.db.get(a.addressId);
    if (!addr || addr.userId !== userId) fail("That address isn't yours.");
    await cancelForAddress(ctx, addr._id);
    await ctx.db.delete(addr._id);
  },
});

// ---------- internal ----------

export const upsert = internalMutation({
  args: { userId: v.id("users"), domain: resendDomainArg },
  handler: async (ctx, { userId, domain: d }): Promise<Id<"domains">> => {
    const now = Date.now();
    const existing = await ctx.db.query("domains").withIndex("by_resend", (q) => q.eq("resendId", d.id)).unique();
    const fields = { name: d.name, region: d.region, status: d.status, sending: d.sending, receiving: d.receiving, records: d.records, checkedAt: now };
    if (existing) {
      if (existing.userId !== userId) throw new Error("Domain belongs to another user.");
      await ctx.db.patch(existing._id, fields);
      return existing._id;
    }
    return await ctx.db.insert("domains", { userId, resendId: d.id, createdAt: now, ...fields });
  },
});

/** Drops domains that no longer exist in Resend (and their addresses' inbox entries; mail stays). */
export const pruneMissing = internalMutation({
  args: { userId: v.id("users"), keepResendIds: v.array(v.string()) },
  handler: async (ctx, { userId, keepResendIds }) => {
    const keep = new Set(keepResendIds);
    const all = await ctx.db.query("domains").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const d of all) {
      if (keep.has(d.resendId)) continue;
      const addrs = await ctx.db.query("addresses").withIndex("by_domain", (q) => q.eq("domainId", d._id)).collect();
      for (const a of addrs) {
        await cancelForAddress(ctx, a._id);
        await ctx.db.delete(a._id);
      }
      await ctx.db.delete(d._id);
    }
  },
});

/** `domain.updated` webhook: same shape as GET /domains/{id}. */
export const applyWebhook = internalMutation({
  args: { userId: v.id("users"), domain: resendDomainArg },
  handler: async (ctx, { userId, domain: d }) => {
    const existing = await ctx.db.query("domains").withIndex("by_resend", (q) => q.eq("resendId", d.id)).unique();
    if (existing && existing.userId !== userId) return;
    const fields = { name: d.name, region: d.region, status: d.status, sending: d.sending, receiving: d.receiving, records: d.records, checkedAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert("domains", { userId, resendId: d.id, createdAt: Date.now(), ...fields });
  },
});

export const getOwned = internalQuery({
  args: { userId: v.id("users"), domainId: v.id("domains") },
  handler: async (ctx, { userId, domainId }) => {
    const d = await ctx.db.get(domainId);
    return d && d.userId === userId ? d : null;
  },
});

/** Domains still waiting on DNS, for the periodic check (indexed by status, skips verified domains). */
export const unverified = internalQuery({
  args: {},
  handler: async (ctx) => {
    const statuses = ["not_started", "pending", "temporary_failure", "failed"] as const;
    const groups = await Promise.all(
      statuses.map((st) => ctx.db.query("domains").withIndex("by_status", (q) => q.eq("status", st)).take(200)),
    );
    return groups.flat().map((d) => ({ userId: d.userId, resendId: d.resendId }));
  },
});
