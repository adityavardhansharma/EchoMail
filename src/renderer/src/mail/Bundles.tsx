// Bundles: mail from one newsletter or service shares a single inbox row, cleared together.
// Grouping is by exact sender address only, so a bill never lands in a bundle of promotions.
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { plural, shortTime, who } from "../lib/format";
import { useMail, type ThreadId, type ThreadRow } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { Glyph } from "./ThreadList";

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
export function BundleRowView({ r, cursor, open, onClick, style }: { r: ListRow; cursor: boolean; open: boolean; onClick: (e: React.MouseEvent) => void; style?: React.CSSProperties }) {
  const b = r.bundle!;
  const cls = ["r", "bundle", b.unread && "u", cursor && "cur", open && "sel", b.expanded && "open"].filter(Boolean).join(" ");
  const subjects = b.rows.slice(0, 3).map((x) => x.subject);
  return (
    <button id={`t-${r.id}`} role="option" aria-selected={open} aria-expanded={b.expanded} className={cls} style={style} onClick={onClick}>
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
}

/** Reading pane for a bundle: what's in it, how much of it you read, and the actions that clear it. */
export function BundlePane({ bundle, actions, onOpen, onToggle, onCleanup }: { bundle: Bundle; actions: React.ReactNode; onOpen: (id: ThreadId) => void; onToggle: () => void; onCleanup: () => void }) {
  const { token } = useMail();
  const s = useQuery(api.cleanup.sender, { sessionToken: token, address: bundle.sender });
  const readPct = s && s.count ? Math.round((s.read / s.count) * 100) : null;
  return (
    <div className="pane">
      <div className="ph">
        {actions}
        <span className="flex-1" />
        <span className="mono d3">bundle</span>
      </div>
      <div className="scroll">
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
