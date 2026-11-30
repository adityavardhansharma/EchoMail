// Rules run at ingest: conditions (all must match) → actions.
export type RuleWhen = { from?: string; to?: string; subject?: string; hasAttachment?: boolean; list?: string };
export type RuleMessage = { from: { name?: string; address: string }; to: { address: string }[]; cc: { address: string }[]; recipientAddress?: string; subject: string; hasAttachments: boolean; listId?: string };

const has = (hay: string, needle: string) => hay.toLowerCase().includes(needle.trim().toLowerCase());

export function ruleMatches(w: RuleWhen, m: RuleMessage): boolean {
  const any = w.from || w.to || w.subject || w.hasAttachment !== undefined || w.list;
  if (!any) return false; // an empty rule never runs on everything
  if (w.from && !has(`${m.from.name ?? ""} ${m.from.address}`, w.from)) return false;
  if (w.to && ![m.recipientAddress ?? "", ...m.to.map((a) => a.address), ...m.cc.map((a) => a.address)].some((a) => has(a, w.to!))) return false;
  if (w.subject && !has(m.subject, w.subject)) return false;
  if (w.hasAttachment !== undefined && m.hasAttachments !== w.hasAttachment) return false;
  if (w.list) {
    if (!m.listId) return false;
    if (w.list !== "any" && !has(m.listId, w.list)) return false;
  }
  return true;
}

export function describeRule(w: RuleWhen): string {
  const parts = [
    w.from && `from ${w.from}`,
    w.to && `to ${w.to}`,
    w.subject && `subject has “${w.subject}”`,
    w.hasAttachment && "has files",
    w.list && (w.list === "any" ? "from a mailing list" : `list ${w.list}`),
  ].filter(Boolean);
  return parts.join(" · ") || "never";
}
