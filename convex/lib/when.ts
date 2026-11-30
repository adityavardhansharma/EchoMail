// Times for snooze, send later and follow-ups. Local time comes in as an offset (minutes, like Date#getTimezoneOffset).

export type Preset = { key: string; label: string; at: number };

function localParts(now: number, tzOffset: number) {
  const local = new Date(now - tzOffset * 60_000);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate(), h: local.getUTCHours(), dow: local.getUTCDay() };
}
const at = (y: number, m: number, d: number, h: number, min: number, tz: number) => Date.UTC(y, m, d, h, min) + tz * 60_000;

/** Later today (+3h), This evening 18:00, Tomorrow 08:00, Next week (Monday 08:00). */
export function presets(now: number, tzOffset: number): Preset[] {
  const p = localParts(now, tzOffset);
  const evening = at(p.y, p.m, p.d, 18, 0, tzOffset);
  const daysToMonday = ((8 - p.dow) % 7) || 7;
  const out: Preset[] = [
    { key: "1", label: "Later today", at: now + 3 * 3600_000 },
    { key: "2", label: p.h < 17 ? "This evening" : "Tomorrow evening", at: p.h < 17 ? evening : evening + 86_400_000 },
    { key: "3", label: "Tomorrow morning", at: at(p.y, p.m, p.d + 1, 8, 0, tzOffset) },
    { key: "4", label: "Next week", at: at(p.y, p.m, p.d + daysToMonday, 8, 0, tzOffset) },
  ];
  // In time order, keys 1–4 follow.
  return out.sort((a, b) => a.at - b.at).map((x, i) => ({ ...x, key: String(i + 1) }));
}

/** "2h", "3d", "1w", "tomorrow 9", "mon", "2026-12-24 09:30", "18:00". Returns epoch ms or null. */
export function parseWhen(input: string, now: number, tzOffset: number): number | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  const rel = s.match(/^(?:in\s+)?(\d+)\s*(m|min|mins|h|hr|hrs|hours?|d|days?|w|weeks?)$/);
  if (rel) {
    const n = Number(rel[1]);
    const u = rel[2][0];
    return now + n * (u === "m" ? 60_000 : u === "h" ? 3600_000 : u === "d" ? 86_400_000 : 7 * 86_400_000);
  }
  const p = localParts(now, tzOffset);
  const time = (str: string | undefined, dflt: number): [number, number] | null => {
    if (!str) return [dflt, 0];
    const t = str.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
    if (!t) return null;
    let h = Number(t[1]);
    if (t[3] === "pm" && h < 12) h += 12;
    if (t[3] === "am" && h === 12) h = 0;
    return h < 24 && Number(t[2] ?? 0) < 60 ? [h, Number(t[2] ?? 0)] : null;
  };
  const abs = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t](.+))?$/);
  if (abs) {
    const t = time(abs[4], 8);
    return t ? at(+abs[1], +abs[2] - 1, +abs[3], t[0], t[1], tzOffset) : null;
  }
  const day = s.match(/^(today|tomorrow|tmrw|mon|tue|wed|thu|fri|sat|sun)[a-z]*(?:\s+(?:at\s+)?(.+))?$/);
  if (day) {
    const t = time(day[2], 8);
    if (!t) return null;
    let offset = 0;
    if (day[1] === "tomorrow" || day[1] === "tmrw") offset = 1;
    else if (day[1] !== "today") {
      const want = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(day[1]);
      offset = ((want - p.dow + 7) % 7) || 7;
    }
    return at(p.y, p.m, p.d + offset, t[0], t[1], tzOffset);
  }
  const onlyTime = time(s, 8);
  if (onlyTime && /\d/.test(s)) {
    let t = at(p.y, p.m, p.d, onlyTime[0], onlyTime[1], tzOffset);
    if (t <= now) t += 86_400_000;
    return t;
  }
  return null;
}
