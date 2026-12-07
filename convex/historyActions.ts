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
import { bytesFromBase64, deleteBlob, putBlob } from "./lib/storage";
import { MAX_SCAN_PAGES, Pacer, receivedFor, resendTime, retryDelay, sentFrom, sentToMessage, type HistoryFile, type HistoryMessage } from "./lib/history";

/** A step works this long, then a fresh one carries on (actions stop at 10 minutes). */
const STEP_MS = 4 * 60_000;
const ATTACHMENT_MAX = 50 * 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Run = { runId: Id<"historyRuns">; gen: number; connectionId: Id<"resendConnections">; address: string; userId: Id<"users"> };

/** The run can't go on: the connection is gone or Resend refuses it. */
class Stop extends Error {}

/** Resend no longer accepts this connection (revoked key or app, dead OAuth refresh token). */
function isAuth(e: unknown): boolean {
  return e instanceof ResendError && (e.isAuthFailure || e.code === "reconnect");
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
      if (r.addressGone) {
        await ctx.runMutation(internal.history.finish, { runId, gen, status: "cancelled" });
        return "cancelled";
      }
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
          const outcome = await fetchOne(ctx, run, pacer, it, end);
          if (outcome === "stopped") return "stopped";
          if (outcome === "later") break; // rate limited past this step's time: the next step picks it up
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

/**
 * Fetches and stores one email. "stopped": the run ended meanwhile. "later": Resend kept rate limiting until this
 * step's time ran out; the item stays pending for the next step (never two steps at once: the run stays touched).
 */
async function fetchOne(
  ctx: ActionCtx,
  run: Run,
  pacer: Pacer,
  it: { id: Id<"historyItems">; resendId: string; direction: "in" | "out"; known: boolean },
  end: number,
): Promise<"stored" | "stopped" | "later"> {
  const store = async (args: { message?: HistoryMessage; known?: boolean }) => {
    const ok = await ctx.runMutation(internal.history.storeItem, { runId: run.runId, gen: run.gen, itemId: it.id, ...args });
    // Stopped while this one was in flight: its files belong to nothing, so they go.
    if (!ok && args.message) for (const f of [...args.message.attachments.map((a) => a.blob), ...(args.message.bodyBlob ? [args.message.bodyBlob] : [])]) await deleteBlob(ctx, f).catch(() => undefined);
    return ok ? ("stored" as const) : ("stopped" as const);
  };
  if (it.known) return store({ known: true });
  let message: HistoryMessage | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      message = it.direction === "out" ? await fetchSent(ctx, run, pacer, it.resendId) : await fetchReceived(ctx, run, pacer, it.resendId);
      break;
    } catch (e) {
      if (isAuth(e)) throw e;
      if (e instanceof ResendError && e.status === 429) {
        pacer.backOff(e.retryAfter ?? 5);
        await ctx.runMutation(internal.history.touch, { runId: run.runId, gen: run.gen });
        if (Date.now() + (e.retryAfter ?? 5) * 1000 >= end) return "later";
        attempt--; // waiting our turn isn't a failed try
        continue;
      }
      // Gone (past Resend's retention since the scan) or broken: count it as failed, keep going.
      if ((e instanceof ResendError && e.status >= 400 && e.status < 500) || attempt >= 2) break;
      await ctx.runMutation(internal.history.touch, { runId: run.runId, gen: run.gen });
      await sleep(retryDelay(attempt));
    }
  }
  return store({ message });
}

/** Reads at most ATTACHMENT_MAX bytes, whatever Content-Length says (or doesn't). */
async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Attachment download failed (${res.status}).`);
  if (Number(res.headers.get("content-length") ?? 0) > ATTACHMENT_MAX) throw new Error("Attachment too large.");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ATTACHMENT_MAX) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Attachment too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) (out.set(c, at), (at += c.length));
  return out;
}

/** Big HTML goes to storage, as for received mail (documents max out at 1 MB). */
async function moveBigBody(ctx: ActionCtx, owner: Id<"users">, m: HistoryMessage): Promise<HistoryMessage> {
  if (!m.html || m.html.length <= INLINE_HTML_MAX) return m;
  const bodyBlob = await putBlob(ctx, owner, new TextEncoder().encode(m.html), "text/html; charset=utf-8", "body");
  return { ...m, html: undefined, bodyBlob };
}

async function fetchSent(ctx: ActionCtx, run: Run, pacer: Pacer, id: string): Promise<HistoryMessage> {
  await pacer.turn();
  return moveBigBody(ctx, run.userId, sentToMessage(await withResend(ctx, run.connectionId, (b) => getSentEmail(b, id))));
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
      // Bcc'd (or reached by an envelope the headers don't show): keep the address so the mail files under it.
      bcc: [...n.to, ...n.cc].some((a) => a.address.toLowerCase() === run.address.toLowerCase()) ? [] : [{ address: run.address }],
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
