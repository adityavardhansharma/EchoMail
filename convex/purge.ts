// Account deletion: removes everything a user owns, a bounded chunk per call so each mutation stays small.
import { v } from "convex/values";
import { type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import type { Doc, Id } from "./_generated/dataModel";
import { deleteBlobInMutation } from "./lib/storage";

const BATCH = 200;
type Ctx = MutationCtx;

/** Deletes up to `n` docs from one source; returns how many went. */
type Step = (ctx: Ctx, userId: Id<"users">, keys: string[]) => Promise<number>;

async function drop(ctx: Ctx, docs: { _id: Id<any> }[]): Promise<number> {
  for (const d of docs) await ctx.db.delete(d._id);
  return docs.length;
}

async function blobKey(ctx: Ctx, ref: Doc<"attachments">["blob"], keys: string[]) {
  if (!ref) return;
  const k = await deleteBlobInMutation(ctx, ref);
  if (k) keys.push(k);
}

const steps: [string, Step][] = [
  // History fetches first: with their runs gone, an in-flight step stores nothing more (and cleans up its files),
  // so no mail or blob lands after the phases below have passed.
  [
    "history",
    async (ctx, u) => {
      const runs = await ctx.db.query("historyRuns").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH);
      for (const r of runs) {
        // A run goes once its items have; a big one takes a few rounds.
        const items = await ctx.db.query("historyItems").withIndex("by_run", (i) => i.eq("runId", r._id)).take(BATCH);
        if (items.length) return drop(ctx, items);
      }
      return drop(ctx, runs);
    },
  ],
  // Others' access first, so nobody sees half a mailbox.
  ["members", async (ctx, u) => drop(ctx, [...(await ctx.db.query("inboxMembers").withIndex("by_owner", (i) => i.eq("ownerId", u)).take(BATCH)), ...(await ctx.db.query("inboxMembers").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))])],
  ["presence", async (ctx, u) => drop(ctx, await ctx.db.query("presence").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["notes", async (ctx, u) => drop(ctx, await ctx.db.query("threadNotes").withIndex("by_owner", (i) => i.eq("ownerId", u)).take(BATCH))],
  [
    "attachments",
    async (ctx, u, keys) => {
      // Attachments carry no user index; reach them through messages and drafts.
      const msgs = await ctx.db.query("messages").withIndex("by_user_date", (i) => i.eq("userId", u)).take(50);
      let n = 0;
      for (const m of msgs) {
        for (const at of await ctx.db.query("attachments").withIndex("by_message", (i) => i.eq("messageId", m._id)).collect()) {
          if (!at.copiedFrom) await blobKey(ctx, at.blob, keys);
          await ctx.db.delete(at._id);
          n++;
        }
        if (m.bodyBlob) await blobKey(ctx, m.bodyBlob, keys);
        await ctx.db.delete(m._id);
        n++;
      }
      return n;
    },
  ],
  [
    "drafts",
    async (ctx, u, keys) => {
      const ds = await ctx.db.query("drafts").withIndex("by_user", (i) => i.eq("userId", u)).take(50);
      for (const d of ds) {
        if (d.sendJob) await ctx.scheduler.cancel(d.sendJob).catch(() => undefined);
        for (const at of await ctx.db.query("attachments").withIndex("by_draft", (i) => i.eq("draftId", d._id)).collect()) {
          if (!at.copiedFrom) await blobKey(ctx, at.blob, keys);
          await ctx.db.delete(at._id);
        }
        await ctx.db.delete(d._id);
      }
      return ds.length;
    },
  ],
  [
    "threads",
    async (ctx, u) => {
      const ts = await ctx.db.query("threads").withIndex("by_starred", (i) => i.eq("userId", u)).take(BATCH);
      for (const t of ts) for (const p of await ctx.db.query("presence").withIndex("by_thread", (i) => i.eq("threadId", t._id)).collect()) await ctx.db.delete(p._id);
      return drop(ctx, ts);
    },
  ],
  ["seen", async (ctx, u) => drop(ctx, await ctx.db.query("inboundSeen").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["queue", async (ctx, u) => drop(ctx, await ctx.db.query("inboundQueue").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  // After threads: deleting them appended their last changes to the log.
  ["syncLog", async (ctx, u) => drop(ctx, await ctx.db.query("syncLog").withIndex("by_user_seq", (i) => i.eq("userId", u)).take(BATCH))],
  ["syncHeads", async (ctx, u) => drop(ctx, await ctx.db.query("syncHeads").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["reverse", async (ctx, u) => drop(ctx, await ctx.db.query("reverseAliases").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["aliases", async (ctx, u) => drop(ctx, await ctx.db.query("aliases").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["destinations", async (ctx, u) => drop(ctx, await ctx.db.query("forwardDestinations").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["contacts", async (ctx, u) => drop(ctx, await ctx.db.query("contacts").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["senderLists", async (ctx, u) => drop(ctx, await ctx.db.query("senderLists").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["templates", async (ctx, u) => drop(ctx, await ctx.db.query("templates").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["rules", async (ctx, u) => drop(ctx, await ctx.db.query("rules").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["senderInboxes", async (ctx, u) => drop(ctx, await ctx.db.query("senderInboxes").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["splits", async (ctx, u) => drop(ctx, await ctx.db.query("splits").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["imageAllow", async (ctx, u) => drop(ctx, await ctx.db.query("imageAllow").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["imports", async (ctx, u) => drop(ctx, await ctx.db.query("imports").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["sends", async (ctx, u) => drop(ctx, await ctx.db.query("broadcastSends").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  [
    "broadcasts",
    async (ctx, u) => {
      const bs = await ctx.db.query("broadcasts").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH);
      for (const b of bs) if (b.sendJob) await ctx.scheduler.cancel(b.sendJob).catch(() => undefined);
      return drop(ctx, bs);
    },
  ],
  ["listContacts", async (ctx, u) => drop(ctx, await ctx.db.query("listContacts").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["forms", async (ctx, u) => drop(ctx, await ctx.db.query("signupForms").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["lists", async (ctx, u) => drop(ctx, await ctx.db.query("lists").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["addresses", async (ctx, u) => drop(ctx, await ctx.db.query("addresses").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["domains", async (ctx, u) => drop(ctx, await ctx.db.query("domains").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["settings", async (ctx, u) => drop(ctx, await ctx.db.query("settings").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  [
    "events",
    async (ctx, u) => {
      const conn = await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", u)).unique();
      return conn ? drop(ctx, await ctx.db.query("webhookEvents").withIndex("by_connection", (i) => i.eq("connectionId", conn._id)).take(BATCH)) : 0;
    },
  ],
  ["usage", async (ctx, u) => drop(ctx, await ctx.db.query("usage").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["tickets", async (ctx, u) => drop(ctx, await ctx.db.query("loginTickets").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["codes", async (ctx, u) => drop(ctx, await ctx.db.query("recoveryCodes").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["sessions", async (ctx, u) => drop(ctx, await ctx.db.query("sessions").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
  ["connection", async (ctx, u) => drop(ctx, await ctx.db.query("resendConnections").withIndex("by_user", (i) => i.eq("userId", u)).take(BATCH))],
];

/** One bounded pass: the first source with anything left. Called in a loop by account.deleteAccount. */
export const chunk = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<{ removed: number; keys: string[]; done: boolean }> => {
    const keys: string[] = [];
    for (const [, step] of steps) {
      const n = await step(ctx, userId, keys);
      if (n > 0) return { removed: n, keys, done: false };
    }
    const user = await ctx.db.get(userId);
    if (user) {
      for (const a of await ctx.db.query("attempts").withIndex("by_key", (i) => i.eq("key", `signin:${user.username}`)).collect()) await ctx.db.delete(a._id);
      for (const a of await ctx.db.query("attempts").withIndex("by_key", (i) => i.eq("key", `reset:${user.username}`)).collect()) await ctx.db.delete(a._id);
      await ctx.db.delete(userId);
    }
    return { removed: user ? 1 : 0, keys, done: true };
  },
});
