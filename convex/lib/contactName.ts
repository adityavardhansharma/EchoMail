// Which name to show for a contact. Names come from mail headers, so some are more trustworthy than others.

/**
 * - "you": a name you gave them yourself. Always wins.
 * - "self": the name in their own From line, i.e. the name their mail account (Gmail, Outlook, an EchoMail inbox) sends with.
 * - "others": a name someone typed for them in a To or Cc line.
 */
export type NameSource = "you" | "self" | "others";

const RANK: Record<NameSource, number> = { others: 1, self: 2, you: 3 };

/** Header display names that are really just the address, or quoting noise. */
export function cleanName(name: string | undefined | null, address: string): string | undefined {
  const n = (name ?? "").replace(/^["'\s]+|["'\s]+$/g, "").replace(/\s+/g, " ").trim();
  if (!n) return undefined;
  const a = address.toLowerCase();
  if (n.toLowerCase() === a || n.toLowerCase() === a.split("@")[0] || n.includes("@")) return undefined;
  return n.slice(0, 120);
}

/**
 * Decide whether a newly seen name replaces the stored one. A better source always replaces;
 * the same source replaces too (people change their display name), except names you set, which only you change.
 */
export function pickName(
  current: { name?: string; source?: NameSource },
  seen: { name?: string; source: NameSource },
): { name?: string; source?: NameSource } | null {
  if (!seen.name) return null;
  if (!current.name) return { name: seen.name, source: seen.source };
  const cur = current.source ?? "others"; // names stored before sources existed count as the weakest
  if (cur === "you" && seen.source !== "you") return null;
  if (RANK[seen.source] < RANK[cur]) return null;
  if (seen.name === current.name && seen.source === cur) return null;
  return { name: seen.name, source: seen.source };
}
