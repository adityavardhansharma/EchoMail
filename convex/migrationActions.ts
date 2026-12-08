// Action steps for data migrations that touch external object storage (R2).
// Pure V8 runtime (no "use node"), gzip-compressing HTML bodies via putHtmlBody (fflate).
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { putHtmlBody } from "./lib/storage";

export const offloadBodiesStep = internalAction({
  args: { cursor: v.union(v.string(), v.null()), offloaded: v.number() },
  handler: async (ctx, a) => {
    const page = await ctx.runQuery(internal.migrations.offloadBodiesPage, { cursor: a.cursor });
    const updates = await Promise.all(
      page.candidates.map(async (c) => ({
        bodyId: c.bodyId,
        messageId: c.messageId,
        blob: c.alreadyHasBlob ? undefined : await putHtmlBody(ctx, c.userId, c.html),
      })),
    );
    const { total } = await ctx.runMutation(internal.migrations.offloadBodiesApply, {
      updates,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      offloaded: a.offloaded,
    });
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.migrationActions.offloadBodiesStep, {
        cursor: page.continueCursor,
        offloaded: total,
      });
    }
  },
});
