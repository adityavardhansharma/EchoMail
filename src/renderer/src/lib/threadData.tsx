// How the reading pane gets its data without waiting:
// - thread metadata (small, changes) comes from a live query kept alive for a few minutes after it's left, and the
//   threads around the cursor are subscribed ahead of time, so j / k / opening are local renders;
// - bodies never change, so each is fetched once: inline ones by a query that never re-runs, big ones and inline
//   images from the native helper's encrypted cache (echoblob:), and remembered in memory for this session.
import { useEffect, useState } from "react";
import { useAction, useConvex } from "convex/react";
import { useQuery as useCachedQuery } from "convex-helpers/react/cache";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useMail, type ThreadId } from "./mail";
import { offlineBodies, useOffline } from "./offline";
import { prerenderMessage } from "../mail/MessageBody";

// ---------- the native helper ----------

let helperState: boolean | null = null;
let helperProbe: Promise<boolean> | null = null;
/**
 * Asked the first time something needs the helper, not when this module loads: asking starts it, and at load
 * time that would put its start-up back on the boot path (main starts it once the page has loaded).
 */
const helperReady = (): Promise<boolean> =>
  (helperProbe ??=
    typeof window !== "undefined" && window.echo?.offline?.kv
      ? window.echo.offline.kv
          .available()
          .catch(() => false)
          .then((ok) => (helperState = ok))
      : Promise.resolve((helperState = false)));

/** Whether the native helper (local cache) is there: null until known (a few ms after start). */
export function useHelper(): boolean | null {
  const [ok, setOk] = useState(helperState);
  useEffect(() => {
    if (ok === null) void helperReady().then(setOk);
  }, [ok]);
  return ok;
}

export const blobUrl = (kind: "att" | "body", id: string) => `${window.echo.blobBase}${kind}/${id}`;

// ---------- threads ----------

/** A thread's metadata (no bodies): live while online, the kept copy while offline (when that's on). */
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

// ---------- bodies ----------

/**
 * Bodies seen this session (they never change), newest last. Bounded by size, not count: 300 newsletters could be
 * 150 MB, and the helper's encrypted cache on disk has them all anyway.
 */
const BODY_CACHE_BYTES = 32 * 1024 * 1024;
const bodies = new Map<string, { text: string | null; html: string | null }>();
let bodyBytes = 0;
const sizeOf = (b: { text: string | null; html: string | null }) => ((b.text?.length ?? 0) + (b.html?.length ?? 0)) * 2;
function keep(id: string, b: { text: string | null; html: string | null }) {
  if (sizeOf(b) > BODY_CACHE_BYTES / 4) return; // one huge body would push everything else out; the helper has it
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

type BodyInput = { messageId: Id<"messages">; html: string | null; text: string | null; bodyInStorage: boolean; bodyIncluded?: boolean };

/**
 * A message's body. Until it's here, `text` is the snippet (so there's always something to read, never a blank
 * "Loading…"), and `pending` says the real one is on its way.
 */
export function useBody(m: BodyInput): { html: string | null; text: string | null; pending: boolean } {
  const { token } = useMail();
  const { online, reading } = useOffline();
  const helper = useHelper();
  const loadBody = useAction(api.files.loadBody);
  const included = m.bodyIncluded !== false;
  const memo = bodies.get(m.messageId);
  const live = useCachedQuery(api.mail.body, !included && !memo && online ? { sessionToken: token, messageId: m.messageId } : "skip");
  const [stored, setStored] = useState<string | null>(() => memo?.html ?? null);
  const [offlineCopy, setOfflineCopy] = useState<{ text: string | null; html: string | null } | null>(null);

  const inline = included ? { text: m.text, html: m.html } : (memo ?? (live ? { text: live.text, html: live.html } : null));
  useEffect(() => {
    if (!included && live) {
      keep(m.messageId, { text: live.text, html: live.html });
      if (reading && !live.html?.length && !live.text) return;
      if (reading && !m.bodyInStorage) offlineBodies.put(m.messageId, { text: live.text, html: live.html });
    }
  }, [included, live, m.messageId, m.bodyInStorage, reading]);

  // Big HTML lives in storage: from the helper's cache when it's there, else the old action.
  const needStored = m.bodyInStorage && !(inline?.html ?? null) && !stored;
  useEffect(() => {
    if (!needStored || helper === null) return;
    let alive = true;
    void (async () => {
      try {
        let html: string | null = null;
        if (helper) {
          const r = await fetch(blobUrl("body", m.messageId));
          if (r.ok) html = await r.text();
        }
        if (html === null && online) {
          const r = await loadBody({ sessionToken: token, messageId: m.messageId });
          if (r.ok) html = r.html;
        }
        if (alive && html !== null) {
          keep(m.messageId, { text: inline?.text ?? m.text, html });
          setStored(html);
        }
      } catch {
        /* keep showing the text */
      }
    })();
    return () => {
      alive = false;
    };
  }, [needStored, helper, online, loadBody, token, m.messageId, m.text, inline?.text]);

  // Offline, and not in memory: the copy kept for offline reading.
  useEffect(() => {
    if (online || included || memo || !reading) return;
    let alive = true;
    void offlineBodies.get(m.messageId).then((b) => alive && b && setOfflineCopy(b));
    return () => {
      alive = false;
    };
  }, [online, included, memo, reading, m.messageId]);

  const got = inline ?? offlineCopy;
  const html = stored ?? got?.html ?? null;
  const text = got?.text ?? m.text;
  const pending = !html && !got && (online || m.bodyInStorage);
  return { html, text, pending };
}

// ---------- prefetch ----------

/** Subscribes ahead to a thread and the bodies it will open with, so moving onto it is a local render. */
function PrefetchOne({ threadId }: { threadId: ThreadId }) {
  const t = useThread(threadId);
  const helper = useHelper();
  const open = t ? t.messages.filter((m, i) => i === t.messages.length - 1 || m.unread) : [];
  useEffect(() => {
    if (!t || !helper) return;
    const stored = open.filter((m) => m.bodyInStorage && !bodies.get(m.id)).map((m) => m.id);
    if (stored.length) window.echo.files.prefetch("body", stored);
    // Inline images ahead of time only for mail from people: newsletters and notifications are where most image
    // bytes are, and they're rarely read closely enough to be worth downloading before they're opened.
    const images = t.kind === "person" ? open.flatMap((m) => m.attachments.filter((a) => a.inline && a.contentId && a.status === "stored").map((a) => a.id)) : [];
    if (images.length) window.echo.files.prefetch("att", images.slice(0, 40));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, helper]);
  return (
    <>
      {open
        .filter((m) => !m.bodyInStorage)
        .slice(-3)
        .map((m) => (
          <PrefetchBody key={m.id} m={m} />
        ))}
    </>
  );
}

function PrefetchBody({ m }: { m: MessageMeta }) {
  const body = useBody({ messageId: m.id, html: m.html, text: m.text, bodyInStorage: m.bodyInStorage, bodyIncluded: m.bodyIncluded });
  const inlineImages = m.attachments.some((a) => a.inline);
  useEffect(() => {
    if (body.html && !body.pending && !inlineImages) return prerenderMessage(body.html, m.imagesAllowed);
  }, [body.html, body.pending, inlineImages, m.imagesAllowed]);
  return null;
}

/**
 * Keeps the given threads subscribed and warm. Waits for the cursor to settle (holding j shouldn't subscribe to
 * every row it passes).
 */
export function ThreadPrefetch({ ids, delay = 120 }: { ids: (ThreadId | null | undefined)[]; delay?: number }) {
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

/** Warms the live query for a thread right away (e.g. on hover), without rendering anything. */
export function usePrewarm() {
  const convex = useConvex();
  const { token } = useMail();
  return (threadId: ThreadId) => {
    const w = convex.watchQuery(api.mail.threadMeta, { sessionToken: token, threadId });
    const unsub = w.onUpdate(() => undefined);
    setTimeout(unsub, 30_000);
  };
}
