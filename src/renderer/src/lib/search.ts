// Search without a live subscription. A search query re-ran on every new email while its screen was open; here
// it's a plain request per query, asked again (a moment later) when the thread store changes. Before the server
// answers, plain-word queries are matched against the threads already held, so results show on the first keystroke.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { SyncRow } from "../../../../convex/lib/threadRow";
import { threadStore } from "./syncStore";

export type SearchResult = FunctionReturnType<typeof api.mail.search>;
/** New mail while a search is open: ask again after this, so a burst is one request. */
const REFRESH_MS = 1500;
const LOCAL_MAX = 50;

/** Threads held locally that contain every word (subject, snippet, senders). Null for queries with operators. */
export function localMatches(q: string, rows: SyncRow[]): SyncRow[] | null {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || words.some((w) => /^[a-z]+:/.test(w) || w.startsWith("-") || w.includes('"'))) return null;
  const out: SyncRow[] = [];
  for (const r of rows) {
    if (r.folder === "trash" || r.folder === "spam") continue;
    const hay = `${r.subject} ${r.snippet} ${r.participants.map((p) => `${p.name ?? ""} ${p.address}`).join(" ")}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push(r);
  }
  return out.sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, LOCAL_MAX);
}

/** The results for `q` (empty string: none): the server's once it has answered, the local matches before that. */
export function useSearch(token: string, q: string): { value: SearchResult | undefined; local: boolean } {
  const convex = useConvex();
  const version = useSyncExternalStore(threadStore.subscribe, threadStore.getVersion);
  const [server, setServer] = useState<{ q: string; value: SearchResult } | null>(null);
  const asked = useRef<{ q: string; version: number; n: number } | null>(null);

  useEffect(() => {
    if (!q) return;
    const first = asked.current?.q !== q;
    const run = () => {
      const n = (asked.current?.n ?? 0) + 1;
      asked.current = { q, version, n };
      void convex
        .query(api.mail.search, { sessionToken: token, q })
        // Only the latest request's answer counts: an older one finishing late mustn't replace a newer refresh.
        .then((value) => setServer((cur) => (asked.current?.n === n ? { q, value } : cur)))
        .catch(() => undefined);
    };
    if (first) {
      run();
      return;
    }
    const t = setTimeout(run, REFRESH_MS);
    return () => clearTimeout(t);
  }, [q, version, convex, token]);

  if (!q) return { value: undefined, local: false };
  if (server?.q === q) return { value: server.value, local: false };
  const local = threadStore.ready ? localMatches(q, threadStore.all()) : null;
  return local ? { value: { results: local, errors: [], scanned: 0 } as unknown as SearchResult, local: true } : { value: undefined, local: false };
}
