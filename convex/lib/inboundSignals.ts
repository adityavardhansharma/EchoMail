// Signals read from a received message at ingest: unsubscribe links, mailing list, spam score.
import { domainOf, header, parseAddress, type Addr } from "./mail";
import { blockedHostname } from "./netGuard";

export type Unsubscribe = { http?: string; mailto?: string; oneClick: boolean };

function isAllowedUnsubHttp(raw: string): boolean {
  if (!/^https:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (blockedHostname(u.hostname)) return false;
    // Drop any IP literal (v4 or v6) at ingest time
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

/** List-Unsubscribe: <https://…>, <mailto:…>; List-Unsubscribe-Post: List-Unsubscribe=One-Click (RFC 8058). */
export function parseUnsubscribe(headers: Record<string, unknown> | null | undefined): Unsubscribe | null {
  const raw = header(headers, "list-unsubscribe");
  if (!raw) return null;
  const urls = raw.match(/<([^>]+)>/g)?.map((x) => x.slice(1, -1).trim()) ?? [];
  const http = urls.find(isAllowedUnsubHttp);
  const mailtoRaw = urls.find((u) => /^mailto:/i.test(u));
  let mailto: string | undefined;
  if (mailtoRaw) {
    try {
      const addr = decodeURIComponent(mailtoRaw.slice(7).split("?")[0]).trim();
      const parsed = parseAddress(addr);
      if (parsed && !/[,;\s]/.test(addr)) mailto = parsed.address;
    } catch {
      // malformed percent-encoding: ignore mailto
    }
  }
  if (!http && !mailto) return null;
  const post = header(headers, "list-unsubscribe-post") ?? "";
  return { ...(http ? { http } : {}), ...(mailto ? { mailto } : {}), oneClick: !!http && /list-unsubscribe=one-click/i.test(post) };
}

export function parseListId(headers: Record<string, unknown> | null | undefined): string | undefined {
  const raw = header(headers, "list-id");
  if (!raw) return undefined;
  return (raw.match(/<([^>]+)>/)?.[1] ?? raw).trim().toLowerCase().slice(0, 200);
}

/** Organizational domain, roughly: the last two labels (three for co.uk-style suffixes). */
export function orgDomain(domain: string): string {
  const parts = domain.toLowerCase().split(".");
  const twoLevel = /^(co|com|net|org|gov|ac|edu)$/.test(parts[parts.length - 2] ?? "") && (parts[parts.length - 1] ?? "").length === 2;
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

const BAD_SUBJECT = /(verify your account|account (has been )?(suspended|locked)|urgent(ly)? (action|response)|you('ve| have) won|wire transfer|gift ?card|crypto(currency)? (investment|opportunity)|password (expires|expired)|unusual sign-?in|invoice overdue.*click)/i;
const LOOKALIKE = /(paypa1|micros0ft|app1e|g00gle|amaz0n|rnicrosoft|faceb00k)/i;

export type SpamVerdict = { score: number; reasons: string[] };

/**
 * A small, explainable score. ≥ 5 goes to Spam. Uses Resend's SPF/DKIM/DMARC results,
 * Reply-To pointing elsewhere, look-alike domains and well-known scam phrasing.
 */
export function spamScore(o: {
  from: Addr;
  replyTo: Addr[];
  subject: string;
  text: string;
  auth?: { spf?: string; dkim?: string; dmarc?: string } | null;
}): SpamVerdict {
  const reasons: string[] = [];
  let score = 0;
  const a = o.auth ?? {};
  if (a.dmarc === "fail") (score += 4, reasons.push("DMARC failed"));
  if (a.spf === "fail" && a.dkim === "fail") (score += 3, reasons.push("SPF and DKIM failed"));
  else if (a.dkim === "fail") (score += 1, reasons.push("DKIM failed"));
  const fromOrg = orgDomain(domainOf(o.from.address));
  const other = o.replyTo.find((r) => orgDomain(domainOf(r.address)) !== fromOrg);
  if (other) (score += 2, reasons.push(`Replies go to ${domainOf(other.address)}`));
  if (o.from.name && /@/.test(o.from.name)) {
    const shown = o.from.name.match(/[\w.+-]+@([\w-]+\.[\w.-]+)/)?.[1];
    if (shown && orgDomain(shown) !== fromOrg) (score += 3, reasons.push(`Name shows ${shown} but mail is from ${domainOf(o.from.address)}`));
  }
  if (LOOKALIKE.test(o.from.address)) (score += 3, reasons.push("Look-alike sender domain"));
  if (BAD_SUBJECT.test(o.subject)) (score += 2, reasons.push("Common scam wording"));
  if (BAD_SUBJECT.test(o.text.slice(0, 2000))) score += 1;
  return { score, reasons };
}

export const SPAM_THRESHOLD = 5;

/** Free mailbox providers: a sender inbox can only match the full address there. */
const SHARED = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com",
  "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "web.de", "mail.com", "zoho.com", "yandex.com", "yandex.ru", "fastmail.com",
  "hey.com", "tutanota.com", "qq.com", "163.com", "126.com", "naver.com", "rediffmail.com", "hotmail.co.uk", "yahoo.co.uk", "yahoo.co.in", "outlook.in",
]);
export function isSharedProvider(domain: string): boolean {
  return SHARED.has(domain.toLowerCase());
}
