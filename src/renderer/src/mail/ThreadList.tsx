import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { shortTime, who } from "../lib/format";
import type { ThreadRow } from "../lib/mail";
import { BundleRowView, type ListRow } from "./Bundles";
import { HighlightChip } from "./Highlights";

export const ROW_H = 56; // 54px row + 2px margins
const OVERSCAN = 8;

export function Glyph({ kind }: { kind: string }) {
  return <i className={`g ${kind}`} aria-hidden />;
}

/** One RegExp per highlight list (the list itself is memoized by the caller), not one per field per render. */
const highlightRes = new WeakMap<string[], RegExp>();
function highlightRe(words: string[]): RegExp {
  let re = highlightRes.get(words);
  if (!re) {
    re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
    highlightRes.set(words, re);
  }
  return re;
}

export function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  // split() ignores lastIndex, so sharing the global RegExp is safe.
  const re = highlightRe(words);
  return (
    <>
      {text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

export function names(r: ThreadRow): string {
  const ps = r.participants.slice(0, 3).map(who);
  return ps.join(", ") || "(unknown)";
}

const NO_WORDS: string[] = [];

/** Absolute placement inside the virtual list, from a number so memoized rows can compare props. */
// Placed with a transform, not `top`: when a row leaves (archived, moved) the rows under it glide up on the
// compositor instead of jumping.
export const rowStyle = (top: number | undefined): React.CSSProperties | undefined => (top === undefined ? undefined : { position: "absolute", top: 0, left: 0, transform: `translateY(${top}px)` });

type RowProps = {
  r: ListRow;
  cursor: boolean;
  open: boolean;
  highlight?: string[];
  /** Either a click handler, or `onPick` with this row's `index` (stable, so the row can skip re-rendering). */
  onClick?: (e: React.MouseEvent) => void;
  index?: number;
  onPick?: (index: number, e: React.MouseEvent) => void;
  /** Offset in the virtual list; rows outside one leave it out. */
  top?: number;
};

/** One list row: shape = category, quiet cursor bar, lifted when open. */
export const RowView = memo(function RowView({ r, cursor, open, highlight = NO_WORDS, onClick, index = 0, onPick, top }: RowProps) {
  const cls = ["r", r.unread && "u", cursor && "cur", open && "sel", r.inBundle && "in-bundle"].filter(Boolean).join(" ");
  return (
    <button id={`t-${r.id}`} role="option" aria-selected={open} className={cls} style={rowStyle(top)} onClick={onClick ?? ((e) => onPick?.(index, e))}>
      <Glyph kind={r.kind} />
      <div className="a">
        <span className="f">
          <Highlight text={names(r)} words={highlight} />
        </span>
        {r.messageCount > 1 && <span className="mono d3">{r.messageCount}</span>}
        {r.starred && <span className="star" aria-label="Pinned">★</span>}
        {r.noReply && <span className="tg h">no reply yet</span>}
        {r.bounced && <span className="tg h">didn't arrive</span>}
        {r.highlight && <HighlightChip h={r.highlight} />}
        {r.labels.slice(0, 2).map((l) => (
          <span key={l} className="tg">
            {l}
          </span>
        ))}
        {r.attachmentCount > 0 && <span className="tg">{r.attachmentCount === 1 ? "1 file" : `${r.attachmentCount} files`}</span>}
        <span className="mono d3 t">{r.folder === "snoozed" && r.snoozedUntil ? `⏾ ${shortTime(r.snoozedUntil)}` : shortTime(r.lastMessageAt)}</span>
      </div>
      <div className="b">
        <b>
          <Highlight text={r.subject} words={highlight} />
        </b>{" "}
        <span>
          — <Highlight text={r.matchSnippet ?? r.snippet} words={highlight} />
        </span>
      </div>
    </button>
  );
});

/** Fixed-height rows, only the visible window rendered, so 50,000 threads scroll like 50. */
export const ThreadList = memo(function ThreadList({
  rows,
  cursor,
  openId,
  onPick,
  onEndReached,
  highlight = NO_WORDS,
  footer,
  listKey = "",
}: {
  /** Which list this is (folder, tab, search). Changing it swaps the rows in at once, without gliding. */
  listKey?: string;
  rows: ListRow[];
  cursor: number;
  openId: string | null;
  /** Keep this stable (useCallback): rows skip re-rendering when nothing about them changed. */
  onPick: (index: number, e: React.MouseEvent) => void;
  onEndReached?: () => void;
  highlight?: string[];
  footer?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(800);
  // Scroll events can fire several times a frame; read scrollTop once per frame.
  const frame = useRef<number | null>(null);
  const onScroll = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (box.current) setTop(box.current.scrollTop);
    });
  }, []);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the keyboard cursor in view.
  useEffect(() => {
    const el = box.current;
    if (!el || cursor < 0) return;
    const y = cursor * ROW_H + 6;
    if (y < el.scrollTop) el.scrollTop = y - 6;
    else if (y + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW_H - el.clientHeight + 6;
  }, [cursor]);

  // A different list arrives whole: rows that happen to be in both shouldn't glide across the pane. Movement is
  // switched off until the new rows have been painted once.
  const list = useRef<HTMLDivElement>(null);
  const shownKey = useRef(listKey);
  useLayoutEffect(() => {
    if (shownKey.current === listKey || !list.current) return;
    shownKey.current = listKey;
    const el = list.current;
    el.classList.add("still");
    let b = 0;
    const a = requestAnimationFrame(() => (b = requestAnimationFrame(() => el.classList.remove("still"))));
    return () => {
      cancelAnimationFrame(a);
      cancelAnimationFrame(b);
      el.classList.remove("still");
    };
  }, [listKey]);

  // The open thread's lift is one element that glides from row to row (the app's one quiet cursor), rather than
  // a background that blinks off one row and on at the next.
  const selected = rows.findIndex((r, i) => (r.bundle ? i === cursor && openId === null : r.id === openId));

  const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((top + height) / ROW_H) + OVERSCAN);

  useEffect(() => {
    if (onEndReached && last >= rows.length - 10) onEndReached();
  }, [last, rows.length, onEndReached]);

  return (
    <div ref={box} className="scroll" onScroll={onScroll} role="listbox" aria-label="Threads" aria-activedescendant={rows[cursor] ? `t-${rows[cursor].id}` : undefined}>
      <div ref={list} className="vlist" style={{ height: rows.length * ROW_H + 12, position: "relative" }}>
        <div className="lift" aria-hidden style={{ transform: `translateY(${Math.max(0, selected) * ROW_H + 6}px)`, opacity: selected < 0 ? 0 : 1 }} />
        {rows.slice(first, last).map((r, i) => {
          const idx = first + i;
          if (r.bundle)
            return <BundleRowView key={r.id} r={r} cursor={idx === cursor} open={idx === cursor && openId === null} top={idx * ROW_H + 6} index={idx} onPick={onPick} />;
          return <RowView key={r.id} r={r} cursor={idx === cursor} open={r.id === openId} highlight={highlight} top={idx * ROW_H + 6} index={idx} onPick={onPick} />;
        })}
      </div>
      {footer}
    </div>
  );
});
