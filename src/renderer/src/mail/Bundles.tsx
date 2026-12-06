// Bundles: mail from one newsletter or service shares a single inbox row, cleared together.
// Grouping is by exact sender address only, so a bill never lands in a bundle of promotions.
import { memo, useCallback, useRef, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { plural, shortTime, who } from "../lib/format";
import { useMail, type ThreadId, type ThreadRow } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { Glyph, rowStyle } from "./ThreadList";
import { usePaneEntrance } from "../lib/motion";

export type Bundle = { key: string; sender: string; name: string; kind: string; ids: ThreadId[]; rows: ThreadRow[]; unread: number; expanded: boolean };
export type ListRow = ThreadRow & { matchSnippet?: string; bundle?: Bundle; inBundle?: boolean };

/** A bundle needs at least this many threads from one sender. */
export const BUNDLE_MIN = 2;

const senderOf = (r: ThreadRow) => r.participants[0]?.address.toLowerCase() ?? "";

/**
 * Folds threads from the same non-person sender into one row at the position of their newest thread.
 * Pinned threads and people stay as they are. An expanded bundle keeps its row and lists its threads under it.
 */
export function bundleRows(rows: ThreadRow[], expanded: Set<string>): ListRow[] {
  const groups = new Map<string, ThreadRow[]>();
  for (const r of rows) {
    if (r.kind === "person" || r.starred) continue;
    const s = senderOf(r);
    if (!s) continue;
    const g = groups.get(s);
    if (g) g.push(r);
    else groups.set(s, [r]);
  }
  const out: ListRow[] = [];
  const placed = new Set<string>();
  for (const r of rows) {
    const s = senderOf(r);
    const g = r.kind !== "person" && !r.starred ? groups.get(s) : undefined;
    if (!g || g.length < BUNDLE_MIN) {
      out.push(r);
      continue;
    }
    if (placed.has(s)) continue;
    placed.add(s);
    const key = `bundle:${s}`;
    const open = expanded.has(key);
    const bundle: Bundle = {
      key,
      sender: s,
      name: who(g[0].participants[0]),
      kind: g[0].kind,
      ids: g.map((x) => x.id),
      rows: g,
      unread: g.filter((x) => x.unread).length,
      expanded: open,
    };
    // The bundle row borrows its newest thread's fields so sorting, times and folders keep working.
    out.push({ ...g[0], id: key as ThreadId, unread: bundle.unread > 0, bundle });
    if (open) for (const x of g) out.push({ ...x, inBundle: true });
  }
  return out;
}

/** The row itself: a small stack of cards, the sender, how many, and the newest subjects. */
export const BundleRowView = memo(function BundleRowView({
  r,
  cursor,
  open,
  top,
  index,
  onPick,
}: {
  r: ListRow;
  cursor: boolean;
  open: boolean;
  /** Offset in the virtual list. */
  top: number;
  index: number;
  /** Stable across renders, so the row can skip re-rendering. */
  onPick: (index: number, e: React.MouseEvent) => void;
}) {
  const b = r.bundle!;
  const cls = ["r", "bundle", b.unread && "u", cursor && "cur", open && "sel", b.expanded && "open"].filter(Boolean).join(" ");
  const subjects = b.rows.slice(0, 3).map((x) => x.subject);
  return (
    <button id={`t-${r.id}`} role="option" aria-selected={open} aria-expanded={b.expanded} className={cls} style={rowStyle(top)} onClick={(e) => onPick(index, e)}>
      <span className="stackg" aria-hidden>
        <Glyph kind={b.kind} />
        <Glyph kind={b.kind} />
      </span>
      <div className="a">
        <span className="f">{b.name}</span>
        <span className="tg x mono">{b.rows.length}</span>
        {b.unread > 0 && <span className="mono d3">{b.unread} new</span>}
        <span className="mono d3 t">{shortTime(b.rows[0].lastMessageAt)}</span>
      </div>
      <div className="b">
        <b>{subjects[0]}</b>
        {subjects.length > 1 && <span> · {subjects.slice(1).join(" · ")}</span>}
      </div>
    </button>
  );
});

/** Reading pane for a bundle: what's in it, how much of it you read, and the actions that clear it. */
export function BundlePane({
  bundle,
  actions,
  onOpen,
  onToggle,
  onCleanup,
  direction = 0,
}: {
  bundle: Bundle;
  actions: React.ReactNode;
  onOpen: (id: ThreadId) => void;
  onToggle: () => void;
  onCleanup: () => void;
  /** Where it came from in the list: 1 from above (j), -1 from below (k), 0 elsewhere. */
  direction?: -1 | 0 | 1;
}) {
  const { token } = useMail();
  const scroller = useRef<HTMLDivElement>(null);
  usePaneEntrance(scroller, bundle.sender, direction);
  const s = useQuery(api.cleanup.sender, { sessionToken: token, address: bundle.sender });
  const readPct = s && s.count ? Math.round((s.read / s.count) * 100) : null;
  return (
    <div className="pane">
      <div className="ph">
        {actions}
        <span className="flex-1" />
        <span className="mono d3">bundle</span>
      </div>
      <div className="scroll" ref={scroller}>
        <div className="rd">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="tg">
              <Glyph kind={bundle.kind} />
              {plural(bundle.rows.length, "thread")}
            </span>
            {bundle.unread > 0 && <span className="tg h">{bundle.unread} unread</span>}
            {s?.ignoredUnsubscribe ? <span className="tg h">still sending after you unsubscribed</span> : null}
          </div>
          <h1 className="sub">{bundle.name}</h1>
          <p className="mono d3 m-0 -mt-2 mb-4" data-selectable>
            {bundle.sender}
          </p>
          {s && readPct !== null && (
            <p className="m-0 mb-5 max-w-[620px] text-[13.5px] leading-[21px] text-ink-soft">
              {plural(s.count, "email")} in 13 weeks, and you opened {s.read}.{" "}
              {readPct < 20 && s.count >= 4 ? "You rarely read these. Unsubscribing stops them at the source." : readPct >= 60 ? "You read most of these, so they're worth keeping." : ""}
            </p>
          )}
          <div className="bundle-list">
            {bundle.rows.map((x) => (
              <button key={x.id} className={`contact-mail ${x.unread ? "u" : ""}`} onClick={() => onOpen(x.id)}>
                <span className="truncate font-medium">{x.subject}</span>
                <span className="truncate text-ink-soft">{x.snippet}</span>
                <span className="mono d3">{shortTime(x.lastMessageAt)}</span>
              </button>
            ))}
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button className="s" keys={["↵"]} onClick={onToggle}>
              {bundle.expanded ? "Fold the bundle" : "Open in the list"}
            </Button>
            <Button className="s ghost" onClick={onCleanup}>
              See this sender in Cleanup
            </Button>
          </div>
          <p className="d3 mt-6 text-[12px]">
            <Kbd keys={["E"]} /> marks all {bundle.rows.length} done · <Kbd keys={["Z"]} /> brings them back
          </p>
        </div>
      </div>
    </div>
  );
}

// ---------- Unsubscribe (shared with Cleanup) ----------

export type How = "one-click" | "email" | "page";

const HOW_LABEL: Record<How, string> = { "one-click": "one click", email: "by email", page: "on their site" };
export const HOW_NOTE: Record<How, string> = {
  "one-click": "Instant. Uses the sender's one-click link; nothing is sent from your address.",
  email: "Sends a short unsubscribe email from your address to the list.",
  page: "This sender only offers a web page, so it opens in your browser.",
};

/** Runs one unsubscribe and says what happened. `confirmEmail` skips the per-sender question (batch already asked). */
export function useUnsubscribe() {
  const { token, say } = useMail();
  const unsubscribe = useAction(api.mailActions.unsubscribe);
  return useCallback(
    async (messageId: Id<"messages">, opts: { confirmEmail?: boolean; quiet?: boolean } = {}): Promise<"done" | "opened" | "skipped" | "failed"> => {
      let r = await unsubscribe({ sessionToken: token, messageId, ...(opts.confirmEmail ? { confirmed: true } : {}) });
      if (r.ok && r.how === "confirm") {
        if (!window.confirm(`Send an unsubscribe email to ${r.to}?`)) return "skipped";
        r = await unsubscribe({ sessionToken: token, messageId, confirmed: true });
      }
      if (!r.ok) {
        if (!opts.quiet) say(r.error);
        return "failed";
      }
      if (r.how === "open") {
        window.echo.openExternal(r.url);
        if (!opts.quiet) say("Opened the sender's unsubscribe page in your browser");
        return "opened";
      }
      if (!opts.quiet) say(r.how === "one-click" ? "Unsubscribed" : "Unsubscribe request sent");
      return "done";
    },
    [say, token, unsubscribe],
  );
}

/** Unsubscribe with its method spelled out, so nobody wonders what clicking does. */
export function UnsubscribeButton({ target, data }: { target: { messageId: Id<"messages">; how: How } | null; data?: string }) {
  const run = useUnsubscribe();
  const [busy, setBusy] = useState(false);
  if (!target) return null;
  return (
    <Button
      className="s"
      keys={["U"]}
      busy={busy}
      data-unsubscribe-target={data}
      title={HOW_NOTE[target.how]}
      onClick={async () => {
        setBusy(true);
        await run(target.messageId);
        setBusy(false);
      }}
    >
      Unsubscribe <span className="d3 font-normal">· {HOW_LABEL[target.how]}</span>
    </Button>
  );
}
