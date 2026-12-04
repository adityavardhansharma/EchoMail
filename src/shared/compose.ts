// Pop-out compose messages cross processes, so both ends check them.
import type { ComposeEvent } from "./ipc";

/** Convex document ids are short lowercase base32 strings. */
export function isDraftId(x: unknown): x is string {
  return typeof x === "string" && /^[a-z0-9]{16,40}$/.test(x);
}

export function validComposeEvent(e: unknown): e is ComposeEvent {
  const x = e as Partial<Record<string, unknown>> | null;
  if (!x || typeof x !== "object") return false;
  if (x.type === "sent") return isDraftId(x.threadId);
  if (x.type === "open") return isDraftId(x.draftId);
  if (x.type === "queued") return isDraftId(x.draftId) && typeof x.sendAt === "number" && Number.isFinite(x.sendAt) && (x.kind === "undo" || x.kind === "later");
  return false;
}

/** The draft a window was opened for, from its location hash ("#compose=<id>"). */
export function composeDraftFromHash(hash: string): string | null {
  const m = /^#compose=([a-z0-9]+)$/.exec(hash);
  return m && isDraftId(m[1]) ? m[1] : null;
}
