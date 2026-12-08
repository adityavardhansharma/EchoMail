// Instant local search + cached non-subscribed server search.
// - Plain words AND thread-level operators (from:, in:, is:unread/read/starred, has:attachment, label:, subject:)
//   match locally in <1 ms on keystroke 1 (memoized, so j/k never re-scans).
// - Full-text archive search hits Convex imperatively (no live subscription), cached in a small 20-entry LRU so
//   switching split tabs or returning to a search is 0 ms.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { parseSearch } from "../../../../convex/lib/searchQuery";
import type { SyncRow } from "../../../../convex/lib/threadRow";
import { threadStore } from "./syncStore";

export type SearchResult = FunctionReturnType<typeof api.mail.search>;
/** Debounce before hitting Convex for full-text archive search; local matches run at 0 ms. */
const SERVER_DEBOUNCE_MS = 150;
/** New mail while a search is open: ask again after this, so a burst is one request. */
const REFRESH_MS = 1500;
const LOCAL_MAX = 50;
const SERVER_CACHE_MAX = 20;
const SERVER_CACHE_TTL_MS = 60_000;

const serverCache = new Map<string, { value: SearchResult; version: number; at: number }>();

function cacheGet(q: string, version: number): SearchResult | null {
  const hit = serverCache.get(q);
  if (!hit) return null;
  if (hit.version !== version || Date.now() - hit.at > SERVER_CACHE_TTL_MS) {
    serverCache.delete(q);
    return null;
  }
  serverCache.delete(q);
  serverCache.set(q, hit);
  return hit.value;
}

function cacheSet(q: string, version: number, value: SearchResult) {
  serverCache.delete(q);
  serverCache.set(q, { value, version, at: Date.now() });
  if (serverCache.size > SERVER_CACHE_MAX) serverCache.delete(serverCache.keys().next().value!);
}

/** Matches held threads locally, supporting both free words and thread-level operators. */
export function localMatches(q: string, rows: SyncRow[]): SyncRow[] | null {
  const p = parseSearch(q);
  if (p.errors.length) return null;
  // Message-only operators (to:, with:, alias:) can't be checked from SyncRow alone.
  if (p.to.length || p.with.length || p.alias.length) return null;
  const words = p.text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^"|"$/g, ""))
    .filter(Boolean);
  if (!words.length && !p.from.length && !p.subject.length && !p.label.length && !p.in && p.unread === undefined && !p.starred && !p.hasAttachment && p.before === undefined && p.after === undefined) {
    return null;
  }
  const out: SyncRow[] = [];
  for (const r of rows) {
    if (p.in === "all") {
      /* include trash/spam only when explicitly requested */
    } else if (p.in === "starred") {
      if (!r.starred || r.folder === "trash") continue;
    } else if (p.in === "sent") {
      if (r.sentAt <= 0 || r.folder === "trash") continue;
    } else if (p.in) {
      if (r.folder !== p.in) continue;
    } else if (r.folder === "trash" || r.folder === "spam") {
      continue;
    }
    if (p.unread !== undefined && r.unread !== p.unread) continue;
    if (p.starred && !r.starred) continue;
    if (p.hasAttachment && r.attachmentCount === 0) continue;
    if (p.before !== undefined && r.lastMessageAt >= p.before) continue;
    if (p.after !== undefined && r.lastMessageAt < p.after) continue;
    if (p.label.length && !p.label.every((l) => r.labels.some((x) => x.toLowerCase() === l))) continue;
    if (p.subject.length) {
      const sub = r.subject.toLowerCase();
      if (!p.subject.every((s) => sub.includes(s))) continue;
    }
    if (p.from.length) {
      const senders = r.participants.map((x) => `${x.name ?? ""} ${x.address}`).join(" ").toLowerCase();
      if (!p.from.every((f) => senders.includes(f))) continue;
    }
    if (words.length) {
      const hay = `${r.subject} ${r.snippet} ${r.participants.map((x) => `${x.name ?? ""} ${x.address}`).join(" ")}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    out.push(r);
  }
  return out.sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, LOCAL_MAX);
}

/** The results for `q` (empty string: none): cached/live server results once answered, memoized local matches before that. */
export function useSearch(token: string, q: string): { value: SearchResult | undefined; local: boolean } {
  const convex = useConvex();
  const version = useSyncExternalStore(threadStore.subscribe, threadStore.getVersion);
  const [server, setServer] = useState<{ q: string; value: SearchResult } | null>(null);
  const asked = useRef<{ q: string; version: number; n: number } | null>(null);
  const cached = q ? cacheGet(q, version) : null;

  useEffect(() => {
    if (!q) return;
    if (cacheGet(q, version)) return;
    const first = asked.current?.q !== q;
    const run = () => {
      const n = (asked.current?.n ?? 0) + 1;
      asked.current = { q, version, n };
      void convex
        .query(api.mail.search, { sessionToken: token, q })
        // Only the latest request's answer counts: an older one finishing late mustn't replace a newer refresh.
        .then((value) => {
          cacheSet(q, version, value);
          setServer((cur) => (asked.current?.n === n ? { q, value } : cur));
        })
        .catch(() => undefined);
    };
    const t = setTimeout(run, first ? SERVER_DEBOUNCE_MS : REFRESH_MS);
    return () => clearTimeout(t);
  }, [q, version, convex, token]);

  const localHits = useMemo(() => {
    if (!q || !threadStore.ready) return null;
    return localMatches(q, threadStore.all());
  }, [q, version]);

  if (!q) return { value: undefined, local: false };
  if (cached) return { value: cached, local: false };
  if (server?.q === q) return { value: server.value, local: false };
  return localHits ? { value: { results: localHits, errors: [], scanned: 0 } as unknown as SearchResult, local: true } : { value: undefined, local: false };
}
