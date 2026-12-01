// What a domain can do right now, from Resend's record statuses.

type Rec = { record: string; type: string; status: string };
type Dom = { status: string; receiving: boolean; sending: boolean; records: Rec[] };

const isReceivingMx = (r: Rec) => r.type.toUpperCase() === "MX" && /receiv|inbound/i.test(`${r.record}`);

export function canReceive(d: Dom): boolean {
  if (!d.receiving) return false;
  const mx = d.records.filter(isReceivingMx);
  if (mx.length) return mx.every((r) => r.status === "verified");
  return d.status === "verified";
}

export function canSend(d: Dom): boolean {
  if (!d.sending) return false;
  if (d.status === "verified") return true;
  const dkim = d.records.filter((r) => r.record.toUpperCase() === "DKIM");
  return dkim.length > 0 && dkim.every((r) => r.status === "verified");
}

/** Addresses unlock once the domain can receive or send. */
export function addressesUnlocked(d: Dom): boolean {
  return canReceive(d) || canSend(d) || d.status === "verified";
}

export function recordsVerified(d: Dom): { done: number; total: number } {
  const relevant = d.records.filter((r) => r.record !== "Tracking" && r.record !== "TrackingCAA");
  return { done: relevant.filter((r) => r.status === "verified").length, total: relevant.length };
}

/** Lowercase host name with at least one dot, no scheme, no trailing dot. */
export function normalizeDomainName(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (s.length > 253) return null;
  const labels = s.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1]) && !/^xn--/.test(labels[labels.length - 1])) return null;
  return s;
}

/** Local part of a new address: letters, digits, dots, dashes, underscores, plus. */
export function localPartProblem(local: string): string | null {
  if (!local) return "Type the part before the @.";
  if (local.length > 64) return "Use at most 64 characters before the @.";
  if (!/^[a-z0-9]([a-z0-9._+-]*[a-z0-9])?$/.test(local) || local.includes("..")) return "Use letters, numbers, dots, dashes, underscores or plus, starting and ending with a letter or number.";
  return null;
}

type ResendDomainLike = {
  id: string;
  name: string;
  status?: string;
  region?: string;
  capabilities?: { sending?: string; receiving?: string };
  records?: { record?: unknown; name?: unknown; type?: unknown; value?: unknown; ttl?: unknown; priority?: unknown; status?: unknown }[];
};

export function toDomainArg(d: ResendDomainLike) {
  return {
    id: d.id,
    name: d.name,
    status: d.status ?? "not_started",
    region: d.region ?? "us-east-1",
    sending: (d.capabilities?.sending ?? "enabled") === "enabled",
    receiving: d.capabilities?.receiving === "enabled",
    records: (d.records ?? []).map((r) => ({
      record: String(r.record ?? ""),
      name: String(r.name ?? ""),
      type: String(r.type ?? ""),
      value: String(r.value ?? ""),
      ttl: r.ttl === undefined ? undefined : String(r.ttl),
      priority: typeof r.priority === "number" ? r.priority : undefined,
      status: String(r.status ?? "not_started"),
    })),
  };
}

