// Fetching an address's earlier mail out of Resend. Pure parts only (matching, shaping, pacing), so they test
// without a deployment; the job itself is convex/history.ts (state) and convex/historyActions.ts (Resend calls).
import { header, htmlToText, parseAddress, parseAddressList, parseMessageIds, type Addr } from "./mail";
import type { ReceivedSummary, SentEmail, SentSummary } from "./resend";
import type { BlobRef } from "./storage";

/** Resend keeps mail this long on Free, Pro and Scale; older history isn't there to fetch. */
export const RESEND_RETENTION_DAYS = 30;
/** List pages scanned per phase before giving up on the rest (100 emails each: 50k emails). */
export const MAX_SCAN_PAGES = 500;
/** Resend's default limit is 2 requests per second per team; stay just under it. */
export const MIN_GAP_MS = 550;

const lower = (list: string[] | null | undefined): string[] => parseAddressList(list ?? []).map((a) => a.address.toLowerCase());

/** Mail Resend received for `address`, by To, Cc or Bcc. Case-insensitive (Resend's own `to` filter isn't). */
export function receivedFor(e: ReceivedSummary, address: string): boolean {
  const a = address.toLowerCase();
  return [...lower(e.to), ...lower(e.cc), ...lower(e.bcc)].includes(a);
}

/** Mail sent through Resend from `address`. */
export function sentFrom(e: SentSummary, address: string): boolean {
  return parseAddress(e.from ?? "")?.address.toLowerCase() === address.toLowerCase();
}

/** Resend's timestamps ("2026-11-30 10:00:00.123+00" or ISO) → ms. */
export function resendTime(s: string | null | undefined): number | null {
  if (!s) return null;
  const resendStyle = /^\d{4}-\d\d-\d\d \d/.test(s);
  const t = Date.parse(resendStyle ? s.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00") : s);
  return Number.isFinite(t) ? t : null;
}

export type HistoryFile = { filename: string; contentType: string; contentId?: string; inline: boolean; size: number; blob: BlobRef };

/** The shape imports.ts stores (same as an .mbox message), so history goes through the same, rule-free path. */
export type HistoryMessage = {
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  from?: Addr;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  replyTo: Addr[];
  subject: string;
  date: number;
  text: string;
  html?: string;
  bodyBlob?: HistoryFile["blob"];
  attachments: HistoryFile[];
  labels: string[];
  system: string[];
  unread: boolean;
  starred: boolean;
  listId?: string;
};

/** A sent email as Resend returns it → a stored, read, outgoing message. */
export function sentToMessage(e: SentEmail): HistoryMessage {
  const h = e.headers ?? {};
  const html = e.html ?? undefined;
  const text = (e.text ?? (html ? htmlToText(html) : "")).slice(0, 200_000);
  const from = parseAddress(e.from ?? "") ?? undefined;
  return {
    // EchoMail's own sends are found by Resend id before this matters; others get a stable id from Resend's.
    messageId: parseMessageIds(e.message_id ?? header(h, "message-id"))[0] ?? `<${e.id}@resend.outbound>`,
    inReplyTo: parseMessageIds(header(h, "in-reply-to"))[0],
    references: parseMessageIds(header(h, "references")).slice(-50),
    from,
    to: parseAddressList(e.to ?? []).slice(0, 100),
    cc: parseAddressList(e.cc ?? []).slice(0, 100),
    bcc: parseAddressList(e.bcc ?? []).slice(0, 100),
    replyTo: parseAddressList(e.reply_to ?? []).slice(0, 10),
    subject: (e.subject ?? "").trim().slice(0, 998),
    date: resendTime(e.created_at) ?? Date.now(),
    text,
    html,
    attachments: [],
    labels: [],
    system: [],
    unread: false,
    starred: false,
  };
}

/** Keeps Resend calls at least `gap` ms apart, and honours a 429's wait. */
export class Pacer {
  private next = 0;
  constructor(
    private gap = MIN_GAP_MS,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private now: () => number = Date.now,
  ) {}
  async turn(): Promise<void> {
    const wait = this.next - this.now();
    if (wait > 0) await this.sleep(wait);
    this.next = this.now() + this.gap;
  }
  /** Resend said slow down: nothing goes out until `seconds` have passed. */
  backOff(seconds: number): void {
    this.next = Math.max(this.next, this.now() + seconds * 1000);
  }
}

/** Waits between tries of one email: 2s, 8s, 32s. */
export const retryDelay = (attempt: number): number => 2000 * 4 ** attempt;
