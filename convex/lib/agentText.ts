// Phase 6: turning mail into compact text for an agent.
import { htmlToText } from "./mail";

/** Cuts quoted history ("On … wrote:" and the `>` lines under it) so a thread reads once, not N times. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const next = lines.slice(i + 1, i + 4).join("\n");
    // "On Tue, 1 Dec 2026 at 10:00, Ann <ann@x.com> wrote:" possibly wrapped onto two lines.
    if (/^\s*On .{0,240}(wrote|écrit|schrieb|escribió):\s*$/i.test(l) || (/^\s*On .{0,200}$/i.test(l) && /^.{0,120}wrote:\s*$/im.test(lines[i + 1] ?? "") && /^\s*>/m.test(next))) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(l.trim())) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function bodyText(m: { text: string | null; html: string | null }, opts: { stripQuotes: boolean; maxChars: number }): { text: string; truncated: boolean } {
  let t = m.text?.trim() ? m.text : m.html ? htmlToText(m.html) : "";
  if (opts.stripQuotes) t = stripQuoted(t) || t;
  t = t.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (t.length > opts.maxChars) return { text: `${t.slice(0, opts.maxChars)}…`, truncated: true };
  return { text: t, truncated: false };
}
