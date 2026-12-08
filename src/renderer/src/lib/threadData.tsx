// How the reading pane gets its data without waiting or wasting Convex subscriptions:
// - thread metadata (small, changes) comes from a live query kept alive briefly (90s), and neighbors around the
//   cursor are subscribed ahead of time;
// - tiny replies (<= 8 KB) arrive directly inside threadMeta (0 extra hops);
// - rich HTML bodies (> 8 KB, gzipped in R2) fetch directly from the Cloudflare Edge Worker URL (`bodyUrl`) via
//   Chromium's native HTTP/3 + C++ gzip + bounded HTTP cache (0 Convex calls, 0 Go helper spawn);
// - legacy inline bodies (> 8 KB) are fetched ONCE via imperative convex.query(api.mail.body), NEVER live-subscribed.
import { useEffect, useState } from "react";
import { useAction, useConvex } from "convex/react";
import { useQuery as useCachedQuery } from "convex-helpers/react/cache";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useMail, type ThreadId } from "./mail";
import { offlineBodies, useOffline } from "./offline";
import { prerenderMessage } from "../mail/MessageBody";

// ---------- the native helper (lazy: only probed when Edge URLs aren't available) ----------

let helperState: boolean | null = null;
let helperProbe: Promise<boolean> | null = null;

const helperReady = (): Promise<boolean> =>
  (helperProbe ??=
    typeof window !== "undefined" && window.echo?.offline?.kv
      ? window.echo.offline.kv
          .available()
          .catch(() => false)
          .then((ok) => (helperState = ok))
      : Promise.resolve((helperState = false)));

/** Whether the native helper is available; pass `needed = false` when Edge URLs already handle blobs so we don't wake it. */
export function useHelper(needed = true): boolean | null {
  const [ok, setOk] = useState(helperState);
  useEffect(() => {
    if (needed && ok === null) void helperReady().then(setOk);
  }, [needed, ok]);
  return ok;
}

export const blobUrl = (kind: "att" | "body", id: string) => `${window.echo.blobBase}${kind}/${id}`;

// ---------- threads ----------

/** A thread's metadata (no heavy bodies): live while online, the kept copy while offline (when that's on). */
export function useThread(threadId: ThreadId | null) {
  const { token } = useMail();
  const { online, rememberThread, recallThread } = useOffline();
  const live = useCachedQuery(api.mail.threadMeta, threadId ? { sessionToken: token, threadId } : "skip");
  useEffect(() => {
    if (live && threadId) rememberThread(threadId, live.lastMessageAt, live);
  }, [live, threadId, rememberThread]);
  if (live !== undefined || online || !threadId) return live;
  return recallThread<NonNullable<typeof live>>(threadId);
}

export type ThreadMeta = NonNullable<ReturnType<typeof useThread>>;
type MessageMeta = ThreadMeta["messages"][number];

// ---------- bodies (bounded RAM LRU, never live-subscribed) ----------

const BODY_CACHE_BYTES = 12 * 1024 * 1024;
const bodies = new Map<string, { text: string | null; html: string | null }>();
const inflightBody = new Map<string, Promise<{ text: string | null; html: string | null } | null>>();
let bodyBytes = 0;

const sizeOf = (b: { text: string | null; html: string | null }) => ((b.text?.length ?? 0) + (b.html?.length ?? 0)) * 2;

function keep(id: string, b: { text: string | null; html: string | null }) {
  if (sizeOf(b) > BODY_CACHE_BYTES / 3) return;
  const had = bodies.get(id);
  if (had) bodyBytes -= sizeOf(had);
  bodies.delete(id);
  bodies.set(id, b);
  bodyBytes += sizeOf(b);
  for (const [oldest, ob] of bodies) {
    if (bodyBytes <= BODY_CACHE_BYTES || oldest === id) break;
    bodyBytes -= sizeOf(ob);
    bodies.delete(oldest);
  }
}

/** Flush body RAM cache (called on tray sleep or sign-out). */
export function clearBodyCache(): void {
  bodies.clear();
  bodyBytes = 0;
}

type BodyInput = {
  messageId: Id<"messages">;
  html: string | null;
  text: string | null;
  bodyInStorage: boolean;
  bodyUrl?: string | null;
  bodyIncluded?: boolean;
};

/**
 * A message's body.
 * - Tiny replies (`bodyIncluded: true`) return immediately with 0 hops.
 * - R2 bodies with `bodyUrl` fetch directly from Cloudflare Edge (0 Convex calls, 0 Go helper spawn).
 * - Legacy inline bodies (`!bodyInStorage && !bodyIncluded`) fetch once via imperative `convex.query(api.mail.body)`.
 */
export function useBody(m: BodyInput): { html: string | null; text: string | null; pending: boolean } {
  const { token } = useMail();
  const { online, reading } = useOffline();
  const convex = useConvex();
  const loadBody = useAction(api.files.loadBody);
  const included = m.bodyIncluded !== false;
  const memo = bodies.get(m.messageId) ?? null;
  // Only probe the Go helper if this stored body has no direct Cloudflare Edge URL.
  const needHelperFallback = m.bodyInStorage && !m.bodyUrl && !memo;
  const helper = useHelper(needHelperFallback);

  const [fetched, setFetched] = useState<{ id: string; body: { text: string | null; html: string | null } } | null>(() =>
    memo ? { id: m.messageId, body: memo } : null,
  );
  const current = included ? { text: m.text, html: m.html } : (memo ?? (fetched?.id === m.messageId ? fetched.body : null));

  // 1. Legacy inline body (>8 KB in messageBodies, not in R2): one-shot imperative query (never live-subscribed!).
  const needInlineQuery = !included && !m.bodyInStorage && !current && online;
  useEffect(() => {
    if (!needInlineQuery) return;
    let alive = true;
    let p = inflightBody.get(m.messageId);
    if (!p) {
      p = convex
        .query(api.mail.body, { sessionToken: token, messageId: m.messageId })
        .then((res) => (res ? { text: res.text, html: res.html } : null))
        .catch(() => null)
        .finally(() => inflightBody.delete(m.messageId));
      inflightBody.set(m.messageId, p);
    }
    void p.then((b) => {
      if (!b) return;
      keep(m.messageId, b);
      if (reading && (b.html?.length || b.text)) offlineBodies.put(m.messageId, b);
      if (alive) setFetched({ id: m.messageId, body: b });
    });
    return () => {
      alive = false;
    };
  }, [needInlineQuery, convex, token, m.messageId, reading]);

  // 2. Stored HTML body (R2 / Convex storage): direct Cloudflare Edge URL first, else Go helper, else action fallback.
  const needStored = m.bodyInStorage && !(current?.html ?? null) && (!!m.bodyUrl || helper !== null);
  useEffect(() => {
    if (!needStored) return;
    let alive = true;
    const key = `stored:${m.messageId}`;
    let p = inflightBody.get(key);
    if (!p) {
      p = (async () => {
        try {
          let html: string | null = null;
          if (m.bodyUrl) {
            const r = await fetch(m.bodyUrl, { credentials: "omit" });
            if (r.ok) html = await r.text();
          }
          if (html === null && helper) {
            const r = await fetch(blobUrl("body", m.messageId));
            if (r.ok) html = await r.text();
          }
          if (html === null && online) {
            const r = await loadBody({ sessionToken: token, messageId: m.messageId });
            if (r.ok) html = r.html;
          }
          return html !== null ? { text: current?.text ?? m.text, html } : null;
        } catch {
          return null;
        }
      })().finally(() => inflightBody.delete(key));
      inflightBody.set(key, p);
    }
    void p.then((b) => {
      if (!b) return;
      keep(m.messageId, b);
      if (alive) setFetched({ id: m.messageId, body: b });
    });
    return () => {
      alive = false;
    };
  }, [needStored, m.bodyUrl, m.messageId, m.text, helper, online, loadBody, token, current?.text]);

  // 3. Offline fallback from opt-in offline bodies store.
  useEffect(() => {
    if (online || included || current || !reading) return;
    let alive = true;
    void offlineBodies.get(m.messageId).then((b) => {
      if (alive && b) setFetched({ id: m.messageId, body: b });
    });
    return () => {
      alive = false;
    };
  }, [online, included, current, reading, m.messageId]);

  const html = current?.html ?? null;
  const text = current?.text ?? m.text;
  const pending = !html && !current && (online || m.bodyInStorage);
  return { html, text, pending };
}

// ---------- prefetch ----------

/** Subscribes ahead to a thread and warms its open message bodies without waking unused daemons. */
function PrefetchOne({ threadId }: { threadId: ThreadId }) {
  const t = useThread(threadId);
  const open = t ? t.messages.filter((m, i) => i === t.messages.length - 1 || m.unread) : [];
  useEffect(() => {
    if (!t) return;
    const edgeStored = open.filter((m) => m.bodyInStorage && m.bodyUrl && !bodies.get(m.id));
    for (const m of edgeStored.slice(-2)) {
      void fetch(m.bodyUrl!, { credentials: "omit" })
        .then((r) => (r.ok ? r.text() : null))
        .then((html) => {
          if (html) keep(m.id, { text: m.text, html });
        })
        .catch(() => undefined);
    }
    // Only use Go helper prefetch when Edge URLs aren't configured.
    const helperStored = open.filter((m) => m.bodyInStorage && !m.bodyUrl && !bodies.get(m.id)).map((m) => m.id);
    if (helperStored.length && helperState) window.echo.files.prefetch("body", helperStored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);
  return (
    <>
      {open
        .filter((m) => !m.bodyInStorage)
        .slice(-2)
        .map((m) => (
          <PrefetchBody key={m.id} m={m} />
        ))}
    </>
  );
}

function PrefetchBody({ m }: { m: MessageMeta }) {
  const body = useBody({
    messageId: m.id,
    html: m.html,
    text: m.text,
    bodyInStorage: m.bodyInStorage,
    bodyUrl: m.bodyUrl,
    bodyIncluded: m.bodyIncluded,
  });
  const inlineImages = m.attachments.some((a) => a.inline);
  useEffect(() => {
    if (body.html && !body.pending && !inlineImages) return prerenderMessage(body.html, m.imagesAllowed);
  }, [body.html, body.pending, inlineImages, m.imagesAllowed]);
  return null;
}

/** Keeps the given threads subscribed and warm once the cursor settles. */
export function ThreadPrefetch({ ids, delay = 150 }: { ids: (ThreadId | null | undefined)[]; delay?: number }) {
  const key = ids.filter(Boolean).join(",");
  const [settled, setSettled] = useState<string>("");
  useEffect(() => {
    const t = setTimeout(() => setSettled(key), delay);
    return () => clearTimeout(t);
  }, [key, delay]);
  const list = settled ? (settled.split(",") as ThreadId[]) : [];
  return (
    <>
      {list.map((id) => (
        <PrefetchOne key={id} threadId={id} />
      ))}
    </>
  );
}

/** Warms the live query for a thread on hover, without rendering anything. */
export function usePrewarm() {
  const convex = useConvex();
  const { token } = useMail();
  return (threadId: ThreadId) => {
    const w = convex.watchQuery(api.mail.threadMeta, { sessionToken: token, threadId });
    const unsub = w.onUpdate(() => undefined);
    setTimeout(unsub, 15_000);
  };
}
