// Lists of contacts for broadcasts: manual adds, CSV import, hosted signup forms with double opt-in.
// Confirm and unsubscribe links carry a signed contact id (lib/crypto signLink); nothing else about the contact is in the URL.
import { v } from "convex/values";
import { internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { fail, maybeUser, requireUser } from "./lib/auth";
import { sha256Hex } from "./lib/crypto";
import { fieldKey, splitTags, type Segment, matchesSegment } from "./lib/lists";
import { parseAddress } from "./lib/mail";

const status = v.union(v.literal("pending"), v.literal("subscribed"), v.literal("unsubscribed"), v.literal("bounced"), v.literal("complained"));
export const segmentV = v.object({
  tags: v.optional(v.array(v.string())),
  field: v.optional(v.object({ key: v.string(), value: v.string() })),
  engagement: v.optional(v.union(v.literal("opened"), v.literal("clicked"), v.literal("notOpened"))),
});

/** A public form id. Not a secret (it sits in the user's own web page), just unlikely to collide. */
function newPublicId(): string {
  const abc = "abcdefghijkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < 14; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

async function ownedList(ctx: QueryCtx, userId: Id<"users">, listId: Id<"lists">) {
  const l = await ctx.db.get(listId);
  if (!l || l.userId !== userId) fail("That list is gone.");
  return l;
}

function contactView(c: Doc<"listContacts">) {
  return { id: c._id, email: c.email, name: c.name ?? null, fields: c.fields, tags: c.tags, status: c.status, source: c.source, opens: c.opens, clicks: c.clicks, lastActivityAt: c.lastActivityAt ?? null, createdAt: c.createdAt, subscribedAt: c.subscribedAt ?? null };
}

// ---------- lists ----------

export const all = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const lists = await ctx.db.query("lists").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    return Promise.all(
      lists.map(async (l) => {
        if (l.counts) return { id: l._id, name: l.name, description: l.description ?? null, createdAt: l.createdAt, counts: l.counts };
        const statuses = ["pending", "subscribed", "unsubscribed", "bounced", "complained"] as const;
        const lengths = await Promise.all(
          statuses.map((s) => ctx.db.query("listContacts").withIndex("by_list_status", (i) => i.eq("listId", l._id).eq("status", s)).take(5000).then((r) => r.length)),
        );
        const counts: Record<string, number> = Object.fromEntries(statuses.map((s, idx) => [s, lengths[idx]]));
        return { id: l._id, name: l.name, description: l.description ?? null, createdAt: l.createdAt, counts };
      }),
    );
  },
});

export const create = mutation({
  args: { sessionToken: v.string(), name: v.string(), description: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const name = a.name.trim().slice(0, 80);
    if (!name) fail("Give the list a name.");
    const dupe = await ctx.db.query("lists").withIndex("by_user", (i) => i.eq("userId", userId).eq("name", name)).first();
    if (dupe) fail(`You already have a list called “${name}”.`);
    return ctx.db.insert("lists", {
      userId,
      name,
      description: a.description?.trim().slice(0, 300) || undefined,
      createdAt: Date.now(),
      counts: { pending: 0, subscribed: 0, unsubscribed: 0, bounced: 0, complained: 0 },
    });
  },
});

export const rename = mutation({
  args: { sessionToken: v.string(), listId: v.id("lists"), name: v.string(), description: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const l = await ownedList(ctx, userId, a.listId);
    const name = a.name.trim().slice(0, 80);
    if (!name) fail("Give the list a name.");
    await ctx.db.patch(l._id, { name, description: a.description?.trim().slice(0, 300) || undefined });
  },
});

/** Deletes a list with its contacts and forms. Sent broadcasts keep their reports. */
export const remove = mutation({
  args: { sessionToken: v.string(), listId: v.id("lists") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const l = await ownedList(ctx, userId, a.listId);
    const contacts = await ctx.db.query("listContacts").withIndex("by_list", (i) => i.eq("listId", l._id)).take(4000);
    for (const c of contacts) await ctx.db.delete(c._id);
    if (contacts.length === 4000) fail("Large list: deleted 4,000 contacts. Run Delete again to finish.");
    for (const f of await ctx.db.query("signupForms").withIndex("by_user", (i) => i.eq("userId", userId)).collect()) if (f.listId === l._id) await ctx.db.delete(f._id);
    await ctx.db.delete(l._id);
  },
});

// ---------- contacts ----------

export const contacts = query({
  args: { sessionToken: v.string(), listId: v.id("lists"), status: v.optional(status), q: v.optional(v.string()), segment: v.optional(segmentV) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const l = await ctx.db.get(a.listId);
    if (!l || l.userId !== userId) return null;
    const st = a.status;
    let cs = st
      ? await ctx.db.query("listContacts").withIndex("by_list_status", (i) => i.eq("listId", l._id).eq("status", st)).take(5000)
      : await ctx.db.query("listContacts").withIndex("by_list", (i) => i.eq("listId", l._id)).take(5000);
    const q = a.q?.trim().toLowerCase();
    if (q) cs = cs.filter((c) => c.email.includes(q) || (c.name ?? "").toLowerCase().includes(q) || c.tags.includes(q));
    if (a.segment) cs = cs.filter((c) => matchesSegment(c, a.segment as Segment));
    const tags = new Set<string>();
    const fields = new Set<string>();
    for (const c of cs) {
      c.tags.forEach((t) => tags.add(t));
      Object.keys(c.fields).forEach((f) => fields.add(f));
    }
    return { total: cs.length, contacts: cs.sort((x, y) => y.createdAt - x.createdAt).slice(0, 500).map(contactView), tags: [...tags].sort(), fields: [...fields].sort() };
  },
});

/** How many subscribed contacts a list + segment reaches (shown before sending). */
export const reach = query({
  args: { sessionToken: v.string(), listId: v.id("lists"), segment: v.optional(segmentV) },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return 0;
    const l = await ctx.db.get(a.listId);
    if (!l || l.userId !== userId) return 0;
    const hasSegment = !!(a.segment?.tags?.length || a.segment?.field || a.segment?.engagement);
    if (!hasSegment && l.counts) return l.counts.subscribed;
    const cs = await ctx.db.query("listContacts").withIndex("by_list_status", (i) => i.eq("listId", l._id).eq("status", "subscribed")).take(15_000);
    return cs.filter((c) => matchesSegment(c, a.segment as Segment | undefined)).length;
  },
});

async function upsertContact(ctx: MutationCtx, userId: Id<"users">, listId: Id<"lists">, c: { email: string; name?: string; fields?: Record<string, string>; tags?: string[] }, source: Doc<"listContacts">["source"], initial: "subscribed" | "pending") {
  const email = c.email.trim().toLowerCase();
  const existing = await ctx.db.query("listContacts").withIndex("by_list", (i) => i.eq("listId", listId).eq("email", email)).unique();
  const fields: Record<string, string> = {};
  for (const [k, val] of Object.entries(c.fields ?? {}).slice(0, 30)) if (fieldKey(k) && val.trim()) fields[fieldKey(k)] = val.trim().slice(0, 500);
  const tags = [...new Set((c.tags ?? []).map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 30);
  const now = Date.now();
  if (existing) {
    // Never resubscribe someone who unsubscribed, bounced or complained by importing them again.
    await ctx.db.patch(existing._id, { name: c.name?.trim().slice(0, 120) || existing.name, fields: { ...existing.fields, ...fields }, tags: [...new Set([...existing.tags, ...tags])].slice(0, 30) });
    return { id: existing._id, created: false, status: existing.status };
  }
  const id = await ctx.db.insert("listContacts", {
    userId,
    listId,
    email,
    name: c.name?.trim().slice(0, 120) || undefined,
    fields,
    tags,
    status: initial,
    source,
    opens: 0,
    clicks: 0,
    createdAt: now,
    ...(initial === "subscribed" ? { subscribedAt: now } : {}),
  });
  return { id, created: true, status: initial };
}

/** Manual add, or a chunk of a CSV import (parsed in the app with the same rules as the tests). */
export const addContacts = mutation({
  args: {
    sessionToken: v.string(),
    listId: v.id("lists"),
    contacts: v.array(v.object({ email: v.string(), name: v.optional(v.string()), fields: v.optional(v.record(v.string(), v.string())), tags: v.optional(v.array(v.string())) })),
    source: v.union(v.literal("manual"), v.literal("csv")),
    tags: v.optional(v.array(v.string())),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const l = await ownedList(ctx, userId, a.listId);
    if (a.contacts.length > 1000) fail("Add at most 1,000 contacts at a time.");
    let added = 0;
    let updated = 0;
    let invalid = 0;
    for (const c of a.contacts) {
      const parsed = parseAddress(c.email);
      if (!parsed) {
        invalid++;
        continue;
      }
      const r = await upsertContact(ctx, userId, l._id, { ...c, email: parsed.address, name: c.name ?? parsed.name, tags: [...(c.tags ?? []), ...(a.tags ?? [])] }, a.source, "subscribed");
      if (r.created) added++;
      else updated++;
    }
    return { added, updated, invalid };
  },
});

export const updateContact = mutation({
  args: { sessionToken: v.string(), contactId: v.id("listContacts"), name: v.optional(v.string()), tags: v.optional(v.string()), fields: v.optional(v.record(v.string(), v.string())), status: v.optional(v.union(v.literal("subscribed"), v.literal("unsubscribed"))) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const c = await ctx.db.get(a.contactId);
    if (!c || c.userId !== userId) fail("That contact is gone.");
    if (a.status === "subscribed" && (c.status === "bounced" || c.status === "complained")) fail(`${c.email} ${c.status === "bounced" ? "bounced" : "marked mail as spam"}, so it stays off the list.`);
    const now = Date.now();
    await ctx.db.patch(c._id, {
      ...(a.name !== undefined ? { name: a.name.trim().slice(0, 120) || undefined } : {}),
      ...(a.tags !== undefined ? { tags: splitTags(a.tags) } : {}),
      ...(a.fields ? { fields: Object.fromEntries(Object.entries(a.fields).filter(([k, x]) => fieldKey(k) && x.trim()).map(([k, x]) => [fieldKey(k), x.trim().slice(0, 500)])) } : {}),
      ...(a.status && a.status !== c.status ? { status: a.status, ...(a.status === "subscribed" ? { subscribedAt: now } : { unsubscribedAt: now }) } : {}),
    });
  },
});

export const removeContacts = mutation({
  args: { sessionToken: v.string(), contactIds: v.array(v.id("listContacts")) },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    for (const id of a.contactIds.slice(0, 500)) {
      const c = await ctx.db.get(id);
      if (c && c.userId === userId) await ctx.db.delete(c._id);
    }
  },
});

/** Per-contact activity: every broadcast they were sent and what they did with it. */
export const activity = query({
  args: { sessionToken: v.string(), contactId: v.id("listContacts") },
  handler: async (ctx, a) => {
    const userId = await maybeUser(ctx, a.sessionToken);
    if (!userId) return null;
    const c = await ctx.db.get(a.contactId);
    if (!c || c.userId !== userId) return null;
    const sends = await ctx.db.query("broadcastSends").withIndex("by_contact", (i) => i.eq("contactId", c._id)).order("desc").take(100);
    const rows = [];
    for (const s of sends) {
      const b = await ctx.db.get(s.broadcastId);
      rows.push({ id: s._id, broadcast: b?.name ?? "(deleted)", subject: b?.subject ?? "", status: s.status, at: s.at, openedAt: s.openedAt ?? null, clickedAt: s.clickedAt ?? null });
    }
    return { contact: contactView(c), sends: rows };
  },
});

// ---------- signup forms ----------

export const forms = query({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    const userId = await maybeUser(ctx, sessionToken);
    if (!userId) return [];
    const fs = await ctx.db.query("signupForms").withIndex("by_user", (i) => i.eq("userId", userId)).collect();
    return Promise.all(fs.map(async (f) => ({ id: f._id, listId: f.listId, list: (await ctx.db.get(f.listId))?.name ?? "", publicId: f.publicId, name: f.name, doubleOptIn: f.doubleOptIn, fromAddressId: f.fromAddressId, tags: f.tags, successUrl: f.successUrl ?? null, submissions: f.submissions })));
  },
});

export const saveForm = mutation({
  args: {
    sessionToken: v.string(),
    id: v.optional(v.id("signupForms")),
    listId: v.id("lists"),
    name: v.string(),
    doubleOptIn: v.boolean(),
    fromAddressId: v.id("addresses"),
    tags: v.string(),
    successUrl: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    await ownedList(ctx, userId, a.listId);
    const from = await ctx.db.get(a.fromAddressId);
    if (!from || from.userId !== userId) fail("Pick one of your addresses to send confirmations from.");
    const successUrl = a.successUrl?.trim() || undefined;
    if (successUrl && !/^https:\/\//i.test(successUrl)) fail("The thank-you page must start with https://.");
    const doc = { listId: a.listId, name: a.name.trim().slice(0, 80) || "Signup form", doubleOptIn: a.doubleOptIn, fromAddressId: a.fromAddressId, tags: splitTags(a.tags), successUrl };
    if (a.id) {
      const f = await ctx.db.get(a.id);
      if (!f || f.userId !== userId) fail("That form is gone.");
      await ctx.db.patch(f._id, doc);
      return f._id;
    }
    return ctx.db.insert("signupForms", { userId, ...doc, publicId: newPublicId(), submissions: 0, createdAt: Date.now() });
  },
});

export const removeForm = mutation({
  args: { sessionToken: v.string(), id: v.id("signupForms") },
  handler: async (ctx, a) => {
    const userId = await requireUser(ctx, a.sessionToken);
    const f = await ctx.db.get(a.id);
    if (f && f.userId === userId) await ctx.db.delete(f._id);
  },
});

// ---------- public endpoints (called by http.ts) ----------

export const formByPublicId = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const f = await ctx.db.query("signupForms").withIndex("by_public", (i) => i.eq("publicId", publicId)).unique();
    if (!f) return null;
    const list = await ctx.db.get(f.listId);
    return list ? { name: f.name, list: list.name, successUrl: f.successUrl ?? null } : null;
  },
});

const SIGNUPS_PER_HOUR = 20;
const FORM_SIGNUPS_PER_HOUR = 300;
const CONFIRMS_PER_EMAIL_DAY = 3;
const CONFIRMS_PER_OWNER_DAY = 500;
const DAY_MS = 24 * 60 * 60_000;

async function hitLimit(ctx: MutationCtx, key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const at = await ctx.db.query("attempts").withIndex("by_key", (i) => i.eq("key", key)).unique();
  const fresh = at && now - at.lastAt < windowMs;
  if (fresh && at.failures >= limit) return false;
  if (at) await ctx.db.patch(at._id, { failures: fresh ? at.failures + 1 : 1, lastAt: now });
  else await ctx.db.insert("attempts", { key, failures: 1, lastAt: now, lockedUntil: 0 });
  return true;
}

/**
 * A signup from the hosted form or the embedded snippet. Rate limited per form and visitor.
 * Double opt-in: the contact waits as pending and a confirmation email goes out.
 */
export const submit = internalMutation({
  args: { publicId: v.string(), email: v.string(), name: v.optional(v.string()), fields: v.record(v.string(), v.string()), visitor: v.string() },
  handler: async (ctx, a): Promise<{ ok: true; successUrl: string | null; confirm: boolean } | { ok: false; error: string; status: number }> => {
    const f = await ctx.db.query("signupForms").withIndex("by_public", (i) => i.eq("publicId", a.publicId)).unique();
    if (!f) return { ok: false, error: "This signup form no longer exists.", status: 404 };
    const now = Date.now();
    // Without a trusted client IP every visitor is "unknown"; the per-form limit below still caps them all.
    if (a.visitor !== "unknown" && !(await hitLimit(ctx, `form:${f.publicId}:${a.visitor}`, SIGNUPS_PER_HOUR, 3_600_000))) {
      return { ok: false, error: "Too many signups from here. Try again later.", status: 429 };
    }
    if (!(await hitLimit(ctx, `form:${f.publicId}:all`, FORM_SIGNUPS_PER_HOUR, 3_600_000))) {
      return { ok: false, error: "This signup form is busy. Try again later.", status: 429 };
    }
    const parsed = parseAddress(a.email);
    if (!parsed || a.email.length > 254) return { ok: false, error: "That doesn't look like an email address.", status: 400 };
    const r = await upsertContact(ctx, f.userId, f.listId, { email: parsed.address, name: a.name, fields: a.fields, tags: f.tags }, "form", f.doubleOptIn ? "pending" : "subscribed");
    await ctx.db.patch(f._id, { submissions: f.submissions + 1 });
    // Someone who unsubscribed may sign up again on purpose; that needs the confirmation email too.
    const needsConfirm = f.doubleOptIn && (r.status === "pending" || r.status === "unsubscribed");
    if (!f.doubleOptIn && r.status === "unsubscribed") await ctx.db.patch(r.id, { status: "subscribed", subscribedAt: now });
    if (needsConfirm) {
      const c = await ctx.db.get(r.id);
      if (c && (!c.confirmSentAt || now - c.confirmSentAt > 10 * 60_000)) {
        const emailHash = (await sha256Hex(parsed.address)).slice(0, 24);
        const okEmail = await hitLimit(ctx, `confirm:${emailHash}`, CONFIRMS_PER_EMAIL_DAY, DAY_MS);
        const okOwner = okEmail && (await hitLimit(ctx, `confirm-owner:${f.userId}`, CONFIRMS_PER_OWNER_DAY, DAY_MS));
        if (okEmail && okOwner) {
          await ctx.db.patch(c._id, { confirmSentAt: now });
          await ctx.scheduler.runAfter(0, internal.broadcastActions.sendConfirmation, { contactId: c._id, formId: f._id });
        }
      }
    }
    return { ok: true, successUrl: f.successUrl ?? null, confirm: needsConfirm };
  },
});

/** The contact id comes from a signed link (http.ts checks the signature). */
export const confirmContact = internalMutation({
  args: { contactId: v.string() },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId("listContacts", a.contactId);
    const c = id ? await ctx.db.get(id) : null;
    if (!c) return null;
    if (c.status === "pending" || c.status === "unsubscribed") await ctx.db.patch(c._id, { status: "subscribed", subscribedAt: Date.now(), unsubscribedAt: undefined });
    return { email: c.email, list: (await ctx.db.get(c.listId))?.name ?? "the list", status: c.status === "bounced" || c.status === "complained" ? c.status : "subscribed" };
  },
});

export const unsubscribeContact = internalMutation({
  args: { contactId: v.string(), broadcastId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId("listContacts", a.contactId);
    const c = id ? await ctx.db.get(id) : null;
    if (!c) return null;
    if (c.status === "subscribed" || c.status === "pending") {
      await ctx.db.patch(c._id, { status: "unsubscribed", unsubscribedAt: Date.now() });
      const bid = a.broadcastId ? ctx.db.normalizeId("broadcasts", a.broadcastId) : null;
      const b = bid ? await ctx.db.get(bid) : null;
      if (b && b.userId === c.userId) await ctx.db.patch(b._id, { stats: { ...b.stats, unsubscribed: b.stats.unsubscribed + 1 } });
    }
    return { email: c.email, list: (await ctx.db.get(c.listId))?.name ?? "the list" };
  },
});

export const contactForConfirm = internalQuery({
  args: { contactId: v.id("listContacts"), formId: v.id("signupForms") },
  handler: async (ctx, a) => {
    const c = await ctx.db.get(a.contactId);
    const f = await ctx.db.get(a.formId);
    if (!c || !f || c.status !== "pending" && c.status !== "unsubscribed") return null;
    const from = await ctx.db.get(f.fromAddressId);
    const list = await ctx.db.get(c.listId);
    const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", c.userId)).unique();
    if (!from || !list || !conn) return null;
    return { contactId: c._id, email: c.email, name: c.name ?? null, list: list.name, from: { address: from.address, name: from.displayName ?? undefined }, connectionId: conn._id };
  },
});

/** Where public signup forms live (this deployment's HTTP host). */
export const siteUrl = query({
  args: {},
  handler: async () => (process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "") || null,
});
