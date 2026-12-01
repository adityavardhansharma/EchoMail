"use node";
// Domain actions that talk to Resend. Each returns { ok: true, ... } or { ok: false, error }.
import { resolveMx } from "node:dns/promises";
import { v } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { caller } from "./lib/actionUser";
import { normalizeDomainName, toDomainArg } from "./lib/domainState";
import { createDomain, enableReceiving, explainResendError, getDomain, listDomains, REGIONS, ResendError, verifyDomain, type Region, type ResendDomain } from "./lib/resend";
import { withResend } from "./lib/resendAuth";

type Fail = { ok: false; error: string; suggestion?: string };

async function save(ctx: ActionCtx, userId: Id<"users">, d: ResendDomain): Promise<Id<"domains">> {
  return ctx.runMutation(internal.domains.upsert, { userId, domain: toDomainArg(d) });
}

/** Pulls every domain (with records) from Resend. */
export const refresh = action({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }): Promise<{ ok: true; count: number } | Fail> => {
    const who = await caller(ctx, sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    try {
      const list = await withResend(ctx, who.connectionId, listDomains);
      for (const d of list) await save(ctx, who.userId, await withResend(ctx, who.connectionId, (b) => getDomain(b, d.id)));
      await ctx.runMutation(internal.domains.pruneMissing, { userId: who.userId, keepResendIds: list.map((d) => d.id) });
      return { ok: true, count: list.length };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});

/** Mail servers already handling a name, ignoring Resend's own inbound hosts. */
async function existingMx(name: string): Promise<string[]> {
  try {
    const mx = await resolveMx(name);
    return mx.map((m) => m.exchange.toLowerCase()).filter((h) => !/amazonaws\.com$|rmta\.net$|resend/.test(h));
  } catch {
    return [];
  }
}

export const add = action({
  args: { sessionToken: v.string(), name: v.string(), region: v.string(), force: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ ok: true; domainId: Id<"domains"> } | Fail> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    const name = normalizeDomainName(a.name);
    if (!name) return { ok: false, error: "That doesn't look like a domain. Try something like mail.example.com." };
    if (!REGIONS.includes(a.region as Region)) return { ok: false, error: "Pick a region from the list." };
    if (!a.force) {
      const mx = await existingMx(name);
      if (mx.length) {
        const suggestion = `mail.${name}`;
        return {
          ok: false,
          suggestion,
          error: `${name} already receives mail at ${mx[0]}. Adding it here would take that mail away. Use a subdomain such as ${suggestion} instead.`,
        };
      }
    }
    try {
      let d: ResendDomain;
      try {
        d = await withResend(ctx, who.connectionId, (b) => createDomain(b, name, a.region as Region));
      } catch (e) {
        // Already in Resend (added from the dashboard): adopt it and make sure receiving is on.
        if (!(e instanceof ResendError) || (e.status !== 409 && e.status !== 422 && e.status !== 403)) throw e;
        const found = (await withResend(ctx, who.connectionId, listDomains)).find((x) => x.name === name);
        if (!found) throw e;
        if (found.capabilities?.receiving !== "enabled") await withResend(ctx, who.connectionId, (b) => enableReceiving(b, found.id));
        d = found;
      }
      const full = await withResend(ctx, who.connectionId, (b) => getDomain(b, d.id));
      return { ok: true, domainId: await save(ctx, who.userId, full) };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});

/** Asks Resend to re-check DNS now, then reads the new record statuses. */
export const verify = action({
  args: { sessionToken: v.string(), domainId: v.id("domains") },
  handler: async (ctx, a): Promise<{ ok: true; status: string } | Fail> => {
    const who = await caller(ctx, a.sessionToken);
    if ("error" in who) return { ok: false, error: who.error };
    const dom = await ctx.runQuery(internal.domains.getOwned, { userId: who.userId, domainId: a.domainId });
    if (!dom) return { ok: false, error: "That domain isn't in your account." };
    try {
      if (!dom.receiving) await withResend(ctx, who.connectionId, (b) => enableReceiving(b, dom.resendId));
      await withResend(ctx, who.connectionId, (b) => verifyDomain(b, dom.resendId));
      const full = await withResend(ctx, who.connectionId, (b) => getDomain(b, dom.resendId));
      await save(ctx, who.userId, full);
      return { ok: true, status: full.status };
    } catch (e) {
      return { ok: false, error: explainResendError(e) };
    }
  },
});

/** Cron: refresh domains still waiting on DNS (webhooks usually beat this). */
export const refreshUnverified = internalAction({
  args: {},
  handler: async (ctx) => {
    const pending = await ctx.runQuery(internal.domains.unverified, {});
    for (const p of pending) {
      const conn = await ctx.runQuery(internal.users.connectionByUser, { userId: p.userId });
      if (!conn || conn.status !== "ok") continue;
      try {
        const full = await withResend(ctx, conn._id, (b) => getDomain(b, p.resendId));
        await save(ctx, p.userId, full);
      } catch {
        /* next run */
      }
    }
  },
});
