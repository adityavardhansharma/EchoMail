// Alias names, reverse-alias addresses and leak detection. Pure; shared by Convex and tests.
import { orgDomain } from "./inboundSignals";

const ADJ = [
  "quiet", "amber", "late", "north", "still", "bright", "calm", "pale", "swift", "low", "soft", "far", "wild", "dry", "early", "deep",
  "brisk", "clear", "dusky", "fresh", "gentle", "hazy", "keen", "lucky", "mellow", "misty", "noble", "plain", "rapid", "rustic", "shy", "silver",
  "sunny", "tidy", "warm", "young", "bold", "cool", "faint", "grand",
];
const NOUN = [
  "fox", "kite", "river", "pine", "harbor", "meadow", "stone", "finch", "cedar", "brook", "comet", "dune", "ember", "fern", "glade", "heron",
  "island", "juniper", "lark", "maple", "orchid", "otter", "pebble", "quill", "reef", "sparrow", "thistle", "tide", "valley", "willow", "wren", "birch",
  "cove", "delta", "field", "grove", "hill", "lake", "moss", "peak",
];

/** quiet.fox.82 — easy to read aloud, ~2.5M combinations per domain. */
export function randomAliasLocal(rand: () => number = Math.random): string {
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  return `${pick(ADJ)}.${pick(NOUN)}.${String(Math.floor(rand() * 100)).padStart(2, "0")}`;
}

/** Local parts we hand out for reverse aliases; custom aliases may not use the prefix. */
export const REVERSE_PREFIX = "rv.";

export function reverseLocal(rand: () => number = Math.random): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < 12; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
  return `${REVERSE_PREFIX}${s}`;
}

/** Problems with a custom alias name, or null. */
export function aliasLocalProblem(local: string): string | null {
  if (!local) return "Type a name for the alias.";
  if (local.length > 64) return "Use at most 64 characters.";
  if (local.startsWith(REVERSE_PREFIX)) return `Names starting with “${REVERSE_PREFIX}” are reserved.`;
  if (!/^[a-z0-9]([a-z0-9._+-]*[a-z0-9])?$/.test(local) || local.includes("..")) return "Use letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.";
  return null;
}

/** A label from the address a catch-all alias was born on: "netflix" → "Netflix". */
export function labelFromLocal(local: string): string {
  const w = local.replace(/[._+-]+/g, " ").trim();
  return w ? w[0].toUpperCase() + w.slice(1) : local;
}

export type LeakState = { domains: string[]; messages: number; senders: string[]; since: number };

/**
 * An alias trusts the organization of its first sender (and any the user okays).
 * Mail from other organizations is a sign the address leaked or was sold.
 */
export function checkLeak(o: { trusted: string[]; leak: LeakState | null; senderAddress: string; at: number }): { trusted: string[]; leak: LeakState | null; unrelated: boolean } {
  const org = orgDomain(o.senderAddress.split("@")[1] ?? "");
  if (!o.trusted.length) return { trusted: [org], leak: o.leak, unrelated: false };
  if (o.trusted.includes(org)) return { trusted: o.trusted, leak: o.leak, unrelated: false };
  const prev = o.leak ?? { domains: [], messages: 0, senders: [], since: o.at };
  const leak: LeakState = {
    domains: prev.domains.includes(org) ? prev.domains : [...prev.domains, org].slice(-10),
    messages: prev.messages + 1,
    senders: prev.senders.includes(o.senderAddress) ? prev.senders : [...prev.senders, o.senderAddress].slice(-20),
    since: prev.since,
  };
  return { trusted: o.trusted, leak, unrelated: true };
}

/** Resend usage per alias: delivered to EchoMail = 1, forwarded out or replied through a reverse alias = 2. */
export function aliasQuota(s: { received: number; forwarded: number; replied: number; sent: number }): number {
  return s.received + 2 * (s.forwarded + s.replied) + s.sent;
}
