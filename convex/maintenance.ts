"use node";
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { deleteR2Keys as deleteKeys } from "./lib/storage";

export const deleteR2Keys = internalAction({
  args: { keys: v.array(v.string()) },
  handler: async (_ctx, { keys }) => {
    await deleteKeys(keys);
  },
});

/** Cron: trash older than 30 days is deleted for good, including stored files. */
export const purgeTrash = internalAction({
  args: {},
  handler: async (ctx) => {
    let total = 0;
    for (let i = 0; i < 40; i++) {
      const r = await ctx.runMutation(internal.mail.purgeOldTrash, {});
      total += r.purged;
      if (r.keys.length) await deleteKeys(r.keys);
      if (!r.more) break;
    }
    return total;
  },
});
