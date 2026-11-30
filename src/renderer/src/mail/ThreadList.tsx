import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { shortTime, who } from "../lib/format";
import type { ThreadRow } from "../lib/mail";

export const ROW_H = 56; // 54px row + 2px margins
const OVERSCAN = 8;

export function Glyph({ kind }: { kind: string }) {
  return <i className={`g ${kind}`} aria-hidden />;
}

export function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  return (
    <>
      {text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

function names(r: ThreadRow): string {
  const ps = r.participants.slice(0, 3).map(who);
  return ps.join(", ") || "(unknown)";
}

/** Fixed-height rows, only the visible window rendered, so 50,000 threads scroll like 50. */
export function ThreadList({
  rows,
  cursor,
  openId,
  onPick,
  onEndReached,
  highlight = [],
  footer,
}: {
  rows: (ThreadRow & { matchSnippet?: string })[];
  cursor: number;
  openId: string | null;
  onPick: (index: number, e: React.MouseEvent) => void;
  onEndReached?: () => void;
  highlight?: string[];
  footer?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(800);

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

  const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((top + height) / ROW_H) + OVERSCAN);

  useEffect(() => {
    if (onEndReached && last >= rows.length - 10) onEndReached();
  }, [last, rows.length, onEndReached]);

  return (
    <div ref={box} className="scroll" onScroll={(e) => setTop(e.currentTarget.scrollTop)} role="listbox" aria-label="Threads" aria-activedescendant={rows[cursor] ? `t-${rows[cursor].id}` : undefined}>
      <div style={{ height: rows.length * ROW_H + 12, position: "relative" }}>
        {rows.slice(first, last).map((r, i) => {
          const idx = first + i;
          const cls = ["r", r.unread && "u", idx === cursor && "cur", r.id === openId && "sel"].filter(Boolean).join(" ");
          return (
            <button
              key={r.id}
              id={`t-${r.id}`}
              role="option"
              aria-selected={r.id === openId}
              className={cls}
              style={{ position: "absolute", top: idx * ROW_H + 6, left: 0 }}
              onClick={(e) => onPick(idx, e)}
            >
              <Glyph kind={r.kind} />
              <div className="a">
                <span className="f">
                  <Highlight text={names(r)} words={highlight} />
                </span>
                {r.messageCount > 1 && <span className="mono d3">{r.messageCount}</span>}
                {r.starred && <span className="star" aria-label="Starred">★</span>}
                {r.attachmentCount > 0 && <span className="tg">{r.attachmentCount === 1 ? "1 file" : `${r.attachmentCount} files`}</span>}
                <span className="mono d3 t">{shortTime(r.lastMessageAt)}</span>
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
        })}
      </div>
      {footer}
    </div>
  );
}
