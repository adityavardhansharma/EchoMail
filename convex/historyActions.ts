"use node";
// Earlier mail from Resend: the Resend half of a history run (state and rules are in history.ts).
// One step lists or fetches for a few minutes at a paced ~2 requests a second, saving progress after every page and
// every email, then hands over to a fresh step. Nothing here is lost if a step dies: the cron in history.ts revives it.
import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { normalizeReceived, INLINE_HTML_MAX } from "./ingest";
import { extractDataUris, htmlToText } from "./lib/mail";
import { isReactionPart } from "./lib/reactions";
import { parseListId, spamScore, SPAM_THRESHOLD } from "./lib/inboundSignals";
import { explainResendError, getReceivedEmail, getSentEmail, listReceivedAttachments, listReceivedPage, listSentPage, ResendError } from "./lib/resend";
import { withResend } from "./lib/resendAuth";
import { bytesFromBase64, putBlob } from "./lib/storage";
import { MAX_SCAN_PAGES, Pacer, receivedFor, resendTime, retryDelay, sentFrom, sentToMessage, type HistoryFile, type HistoryMessage } from "./lib/history";

/** A step works this long, then a fresh one carries on (actions stop at 10 minutes). */
const STEP_MS = 4 * 60_000;
const ATTACHMENT_MAX = 50 * 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Run = { runId: Id<"historyRuns">; gen: number; connectionId: Id<"resendConnections">; address: string; userId: Id<"users"> };

/** The run can't go on: the connection is gone or Resend refuses it. */
class Stop extends Error {}

function isAuth(e: unknown): boolean {
  return e instanceof ResendError && (e.status === 401 || e.code === "reconnect");
}

export const step = internalAction({
  args: { runId: v.id("historyRuns"), gen: v.number() },
  handler: async (ctx, { runId, gen }) => {
    const end = Date.now() + STEP_MS;
    const pacer = new Pacer();
    let strikes = 0; // consecutive failures listing a page
    while (Date.now() < end) {
      const r = await ctx.runQuery(internal.history.load, { runId, gen });
      if (!r) return "stopped";
      if (!r.connectionId) return finish(ctx, runId, gen, "Resend isn't connected any more.");
      const run: Run = { runId, gen, connectionId: r.connectionId, address: r.address, userId: r.userId };
      try {
        if (r.status === "scanning") {
          await scanPage(ctx, run, pacer, r.phase, r.cursor ?? undefined, r.pages);
          strikes = 0;
          continue;
        }
        const items = await ctx.runQuery(internal.history.pending, { runId, limit: 20 });
        if (!items.length) {
          await ctx.runMutation(internal.history.finish, { runId, gen, status: "done" });
          return "done";
        }
        for (const it of items) {
          if (Date.now() >= end) break;
          if (!(await fetchOne(ctx, run, pacer, it))) return "stopped";
        }
      } catch (e) {
        if (e instanceof Stop || isAuth(e)) return finish(ctx, runId, gen, isAuth(e) ? "Resend needs reconnecting. Reconnect, then fetch again." : (e as Error).message);
        if (e instanceof ResendError && e.status === 429) {
          pacer.backOff(e.retryAfter ?? 5);
          continue;
        }
        if (++strikes >= 5) return finish(ctx, runId, gen, explainResendError(e));
        await ctx.runMutation(internal.history.touch, { runId, gen });
        await sleep(retryDelay(Math.min(strikes - 1, 2)));
      }
    }
    await ctx.scheduler.runAfter(0, internal.historyActions.step, { runId, gen });
    return "continued";
  },
});

async function finish(ctx: ActionCtx, runId: Id<"historyRuns">, gen: number, error: string) {
  await ctx.runMutation(internal.history.finish, { runId, gen, status: "failed", error });
  return "failed";
}

/** One list page of the current phase: keep what belongs to the address. */
async function scanPage(ctx: ActionCtx, run: Run, pacer: Pacer, phase: "received" | "sent", cursor: string | undefined, pages: number) {
  await pacer.turn();
  let items: { resendId: string; direction: "in" | "out"; at: number }[];
  let page: { data: { id: string }[]; hasMore: boolean };
  if (phase === "received") {
    const p = await withResend(ctx, run.connectionId, (b) => listReceivedPage(b, { limit: 100, after: cursor }));
    page = p;
    items = p.data.filter((e) => receivedFor(e, run.address)).map((e) => ({ resendId: e.id, direction: "in" as const, at: resendTime(e.created_at) ?? 0 }));
  } else {
    let p;
    try {
      p = await withResend(ctx, run.connectionId, (b) => listSentPage(b, { limit: 100, after: cursor }));
    } catch (e) {
      // Some connections can read received mail but not sent mail. Bring over what we can and say so.
      if (e instanceof ResendError && (e.status === 403 || e.status === 404 || e.status === 405)) {
        await ctx.runMutation(internal.history.addScanned, {
          runId: run.runId,
          gen: run.gen,
          scanned: 0,
          items: [],
          phaseDone: true,
          note: "Resend didn't share sent mail with this connection, so only received mail came over.",
        });
        return;
      }
      throw e;
    }
    page = p;
    items = p.data.filter((e) => sentFrom(e, run.address)).map((e) => ({ resendId: e.id, direction: "out" as const, at: resendTime(e.created_at) ?? 0 }));
  }
  const last = page.data[page.data.length - 1]?.id;
  const capped = pages + 1 >= MAX_SCAN_PAGES && page.hasMore;
  await ctx.runMutation(internal.history.addScanned, {
    runId: run.runId,
    gen: run.gen,
    scanned: page.data.length,
    items,
    cursor: last,
    phaseDone: !page.hasMore || !last || capped,
    ...(capped ? { note: `Stopped looking after ${(MAX_SCAN_PAGES * 100).toLocaleString("en-US")} ${phase} emails in Resend; the newest ones came over.` } : {}),
  });
}

/** Fetches and stores one email. False when the run was stopped meanwhile. */
async function fetchOne(ctx: ActionCtx, run: Run, pacer: Pacer, it: { id: Id<"historyItems">; resendId: string; direction: "in" | "out"; known: boolean }): Promise<boolean> {
  if (it.known) return await ctx.runMutation(internal.history.storeItem, { runId: run.runId, gen: run.gen, itemId: it.id, known: true });
  let message: HistoryMessage | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      if (it.direction === "out") {
        await pacer.turn();
        message = sentToMessage(await withResend(ctx, run.connectionId, (b) => getSentEmail(b, it.resendId)));
      } else {
        message = await fetchReceived(ctx, run, pacer, it.resendId);
      }
      break;
    } catch (e) {
      if (isAuth(e)) throw e;
      if (e instanceof ResendError && e.status === 429) {
        pacer.backOff(e.retryAfter ?? 5);
        attempt--; // waiting our turn isn't a failed try
        continue;
      }
      // Gone (past Resend's retention since the scan) or broken: count it as failed, keep going.
      if ((e instanceof ResendError && e.status >= 400 && e.status < 500) || attempt >= 2) break;
      await ctx.runMutation(internal.history.touch, { runId: run.runId, gen: run.gen });
      await sleep(retryDelay(attempt));
    }
  }
  return await ctx.runMutation(internal.history.storeItem, { runId: run.runId, gen: run.gen, itemId: it.id, message });
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Attachment download failed (${res.status}).`);
  if (Number(res.headers.get("content-length") ?? 0) > ATTACHMENT_MAX) throw new Error("Attachment too large.");
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchReceived(ctx: ActionCtx, run: Run, pacer: Pacer, id: string): Promise<HistoryMessage> {
  await pacer.turn();
  const email = await withResend(ctx, run.connectionId, (b) => getReceivedEmail(b, id));
  const n = normalizeReceived(email);
  const owner = run.userId;
  const files: HistoryFile[] = [];
  if ((email.attachments ?? []).length) {
    await pacer.turn();
    const metas = await withResend(ctx, run.connectionId, (b) => listReceivedAttachments(b, id));
    for (const m of metas) {
      const contentType = m.content_type || "application/octet-stream";
      if (isReactionPart(contentType, m.content_disposition ?? undefined)) continue;
      if (!m.download_url) continue;
      try {
        const bytes = await download(m.download_url);
        files.push({
          filename: (m.filename || "attachment").slice(0, 255),
          contentType,
          contentId: m.content_id ? m.content_id.replace(/^<|>$/g, "") : undefined,
          inline: m.content_disposition === "inline" && !!m.content_id,
          size: bytes.length,
          blob: await putBlob(ctx, owner, bytes, contentType),
        });
      } catch {
        /* a file that won't download is left out; the message still comes over */
      }
    }
  }

  let html = email.html ?? undefined;
  if (html) {
    const extracted = extractDataUris(html);
    html = extracted.html;
    for (const img of extracted.images) {
      const bytes = bytesFromBase64(img.base64);
      files.push({
        filename: `${img.cid}.${img.contentType.split("/")[1]?.replace(/[^a-z0-9]/g, "") || "img"}`,
        contentType: img.contentType,
        contentId: img.cid,
        inline: true,
        size: bytes.length,
        blob: await putBlob(ctx, owner, bytes, img.contentType),
      });
    }
  }
  const text = (email.text ?? (html ? htmlToText(html) : "")).slice(0, 200_000);
  let bodyBlob: HistoryMessage["bodyBlob"];
  if (html && html.length > INLINE_HTML_MAX) {
    bodyBlob = await putBlob(ctx, owner, new TextEncoder().encode(html), "text/html; charset=utf-8", "body");
    html = undefined;
  }
  const spam = spamScore({ from: n.from, replyTo: n.replyTo, subject: n.subject, text, auth: email.authentication ?? undefined }).score >= SPAM_THRESHOLD;
  return {
      messageId: n.messageId,
      inReplyTo: n.inReplyTo,
      references: n.references.slice(-50),
      from: n.from,
      to: n.to.slice(0, 100),
      cc: n.cc.slice(0, 100),
      bcc: [],
      replyTo: n.replyTo.slice(0, 10),
      subject: n.subject.slice(0, 998),
      date: n.date,
      text,
      html,
      bodyBlob,
      attachments: files,
      labels: [],
      system: spam ? ["spam"] : [],
      unread: false,
      starred: false,
    listId: parseListId(email.headers),
  };
}
