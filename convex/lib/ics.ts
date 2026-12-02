// Just enough iCalendar (RFC 5545) to show an invite card and answer it.
import { parseAddress } from "./mail";

export type Invite = {
  method: string;
  uid: string;
  summary: string;
  start?: number;
  end?: number;
  allDay?: boolean;
  location?: string;
  organizer?: string;
  sequence?: number;
};

/** Unfolds continuation lines and splits into NAME;PARAMS:VALUE entries. */
function lines(ics: string): { name: string; params: Record<string, string>; value: string }[] {
  const unfolded = ics.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const out = [];
  for (const raw of unfolded.split("\n")) {
    const i = raw.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (i < 0) continue;
    const [name, ...paramParts] = raw.slice(0, i).split(";");
    const params: Record<string, string> = {};
    for (const p of paramParts) {
      const [k, ...rest] = p.split("=");
      params[k.toUpperCase()] = rest.join("=").replace(/^"|"$/g, "");
    }
    out.push({ name: name.toUpperCase(), params, value: raw.slice(i + 1) });
  }
  return out;
}

const unescape = (s: string) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

/** 20261203T150000Z, 20261203T150000 (floating, treated as UTC), or 20261203 (all day). */
export function parseIcsDate(v: string): { t: number; allDay: boolean } | null {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const t = Date.UTC(+y, +mo - 1, +d, h ? +h : 0, mi ? +mi : 0, s ? +s : 0);
  return Number.isFinite(t) ? { t, allDay: !h } : null;
}

export function parseInvite(ics: string): Invite | null {
  const all = lines(ics);
  const method = all.find((l) => l.name === "METHOD")?.value.trim().toUpperCase() ?? "PUBLISH";
  const startIdx = all.findIndex((l) => l.name === "BEGIN" && l.value.trim().toUpperCase() === "VEVENT");
  if (startIdx < 0) return null;
  const ev: Record<string, { params: Record<string, string>; value: string }> = {};
  for (let i = startIdx + 1; i < all.length; i++) {
    const l = all[i];
    if (l.name === "END" && l.value.trim().toUpperCase() === "VEVENT") break;
    if (l.name === "BEGIN") {
      // skip nested VALARM etc.
      const end = all.findIndex((x, j) => j > i && x.name === "END" && x.value.trim() === l.value.trim());
      i = end < 0 ? i : end;
      continue;
    }
    ev[l.name] ??= { params: l.params, value: l.value };
  }
  const uid = ev.UID?.value.trim().slice(0, 255);
  if (!uid) return null;
  const start = ev.DTSTART ? parseIcsDate(ev.DTSTART.value.trim()) : null;
  const end = ev.DTEND ? parseIcsDate(ev.DTEND.value.trim()) : null;
  const orgRaw = ev.ORGANIZER?.value.replace(/^mailto:/i, "").trim();
  const organizer = orgRaw && !/[,;\s]/.test(orgRaw) ? parseAddress(orgRaw)?.address : undefined;
  return {
    method,
    uid,
    summary: unescape(ev.SUMMARY?.value ?? "(no title)").slice(0, 300),
    ...(start ? { start: start.t, allDay: start.allDay } : {}),
    ...(end ? { end: end.t } : {}),
    ...(ev.LOCATION ? { location: unescape(ev.LOCATION.value).slice(0, 300) } : {}),
    ...(organizer ? { organizer } : {}),
    ...(ev.SEQUENCE ? { sequence: Number(ev.SEQUENCE.value) || 0 } : {}),
  };
}

const icsStamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const esc = (s: string) => s.replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");

export type Partstat = "ACCEPTED" | "TENTATIVE" | "DECLINED";

/** The METHOD:REPLY calendar object sent back to the organizer. */
export function buildReply(o: { invite: Invite; attendee: string; name?: string; partstat: Partstat; now?: number }): string {
  const i = o.invite;
  const line = (s: string) => s.replace(/[\r\n]+/g, " ");
  const dt = (t: number | undefined, allDay?: boolean) => (t === undefined ? null : allDay ? new Date(t).toISOString().slice(0, 10).replace(/-/g, "") : icsStamp(t));
  const rows = [
    "BEGIN:VCALENDAR",
    "PRODID:-//EchoMail//EN",
    "VERSION:2.0",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    `UID:${line(i.uid).slice(0, 255)}`,
    `DTSTAMP:${icsStamp(o.now ?? Date.now())}`,
    ...(i.start !== undefined ? [`DTSTART${i.allDay ? ";VALUE=DATE" : ""}:${dt(i.start, i.allDay)}`] : []),
    ...(i.end !== undefined ? [`DTEND${i.allDay ? ";VALUE=DATE" : ""}:${dt(i.end, i.allDay)}`] : []),
    `SEQUENCE:${i.sequence ?? 0}`,
    `SUMMARY:${esc(line(i.summary))}`,
    ...(i.organizer ? [`ORGANIZER:mailto:${line(i.organizer)}`] : []),
    `ATTENDEE;PARTSTAT=${o.partstat}${o.name ? `;CN="${line(o.name).replace(/"/g, "")}"` : ""}:mailto:${line(o.attendee)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return rows.join("\r\n") + "\r\n";
}
