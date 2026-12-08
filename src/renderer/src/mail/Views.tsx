// The inbox styles over the same data: Tabs, Streams (with the Feed), Split and Sections.
import { useEffect, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { longTime, shortTime, who } from "../lib/format";
import { useMail, type Kind, type ThreadRow } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { MessageBody } from "./MessageBody";
import { useThread } from "../lib/threadData";
import { Glyph, RowView } from "./ThreadList";

export type ViewMode = "classic" | "tabs" | "streams" | "split" | "sections";
export type InboxSpec = { key: string; label: string; kinds?: Kind[]; query?: string; feed?: boolean; splitId?: string };

export const VIEW_LABEL: Record<ViewMode, string> = { classic: "Classic", tabs: "Tabs", streams: "Streams", split: "Split", sections: "Sections" };

export function specsFor(mode: ViewMode, splits: { id: string; name: string; query: string }[]): InboxSpec[] {
  if (mode === "tabs")
    return [
      { key: "primary", label: "Primary", kinds: ["person"] },
      { key: "updates", label: "Updates", kinds: ["update"] },
      { key: "newsletters", label: "Newsletters", kinds: ["newsletter"] },
      { key: "receipts", label: "Receipts", kinds: ["record"] },
    ];
  if (mode === "streams")
    return [
      { key: "inbox", label: "Inbox", kinds: ["person"] },
      { key: "feed", label: "Feed", kinds: ["newsletter"], feed: true },
      { key: "records", label: "Records", kinds: ["record", "update"] },
    ];
  if (mode === "split")
    return [
      { key: "important", label: "Important", kinds: ["person"] },
      { key: "other", label: "Other", kinds: ["newsletter", "record", "update"] },
      ...splits.map((s) => ({ key: `split-${s.id}`, label: s.name, query: s.query, splitId: s.id })),
    ];
  return [{ key: "all", label: "Inbox" }];
}

/** Unread count for a spec, from the sidebar counts. */
export function specCount(spec: InboxSpec, byKind: Record<string, number> | undefined): number | null {
  if (!spec.kinds || !byKind) return null;
  return spec.kinds.reduce((s, k) => s + (byKind[k] ?? 0), 0);
}

export function ModeTabs({
  specs,
  current,
  byKind,
  mode,
  onPick,
  onAddSplit,
  onRemoveSplit,
}: {
  specs: InboxSpec[];
  current: number;
  byKind?: Record<string, number>;
  mode: ViewMode;
  onPick: (i: number) => void;
  onAddSplit?: () => void;
  onRemoveSplit?: (id: string) => void;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={`${VIEW_LABEL[mode]} view`}>
      {specs.map((s, i) => {
        const n = specCount(s, byKind);
        return (
          <button key={s.key} role="tab" aria-selected={i === current} className={`tab ${i === current ? "on" : ""}`} onClick={() => onPick(i)} onDoubleClick={() => s.splitId && onRemoveSplit?.(s.splitId)}>
            {mode === "split" ? <span className="mono d3">{i + 1}</span> : s.kinds?.length === 1 ? <Glyph kind={s.kinds[0]} /> : null}
            {s.label}
            {!!n && <span className="n">{n}</span>}
          </button>
        );
      })}
      {mode === "split" && onAddSplit && (
        <button className="tab" onClick={onAddSplit} title="New split from a search">
          +
        </button>
      )}
      <span className="flex-1" />
      <span className="echo-hint mono d3">
        {mode === "tabs" ? (
          <>
            <Kbd keys={["1"]} />…<Kbd keys={[String(specs.length)]} /> switch
          </>
        ) : (
          <>
            <Kbd keys={["Tab"]} /> next
          </>
        )}
      </span>
    </div>
  );
}

// ---------- Sections ----------

export const SECTIONS: { key: string; label: string; test: (r: ThreadRow) => boolean }[] = [
  { key: "pinned", label: "Pinned", test: (r) => r.starred },
  { key: "people", label: "People", test: (r) => r.kind === "person" },
  { key: "notifications", label: "Notifications", test: (r) => r.kind === "update" || r.kind === "record" },
  { key: "newsletters", label: "Newsletters", test: (r) => r.kind === "newsletter" },
];

export type Section = { key: string; label: string; rows: ThreadRow[] };

export function groupSections(rows: ThreadRow[]): Section[] {
  const taken = new Set<string>();
  return SECTIONS.map((s) => {
    const mine = rows.filter((r) => !taken.has(r.id) && s.test(r));
    for (const r of mine) taken.add(r.id);
    return { key: s.key, label: s.label, rows: mine };
  }).filter((s) => s.rows.length > 0);
}

export function SectionsList({
  sections,
  folded,
  onToggle,
  cursorId,
  openId,
  onPick,
  onClear,
}: {
  sections: Section[];
  folded: Set<string>;
  onToggle: (key: string) => void;
  cursorId: string | null;
  openId: string | null;
  onPick: (id: string) => void;
  onClear: (s: Section) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cursorId) document.getElementById(`t-${cursorId}`)?.scrollIntoView({ block: "nearest" });
  }, [cursorId]);
  return (
    <div className="scroll pb-4" ref={box} role="listbox" aria-label="Threads by section">
      {sections.map((s) => {
        const isFolded = folded.has(s.key);
        const unread = s.rows.filter((r) => r.unread).length;
        const senders = [...new Set(s.rows.map((r) => who(r.participants[0])))].slice(0, 3).join(", ");
        return (
          <section key={s.key}>
            <div className="flex items-center pr-3">
              <button className="sec" onClick={() => onToggle(s.key)} aria-expanded={!isFolded}>
                <span className="mono d3 w-3">{isFolded ? "▸" : "▾"}</span>
                {s.label}
                <span className="mono d3">{s.rows.length}</span>
                {isFolded && <span className="d3 truncate font-normal">{unread ? `${unread} unread · ` : ""}{senders}</span>}
              </button>
              <Button className="s ghost" keys={["Shift", "E"]} onClick={() => onClear(s)} title={`Mark every thread in ${s.label} done`}>
                Clear
              </Button>
            </div>
            {!isFolded && s.rows.map((r) => <RowView key={r.id} r={r} cursor={r.id === cursorId} open={r.id === openId} onClick={() => onPick(r.id)} />)}
          </section>
        );
      })}
    </div>
  );
}

// ---------- The Feed: newsletters as a readable scrolling feed ----------

function FeedItem({ r, current, onOpen }: { r: ThreadRow; current: boolean; onOpen: () => void }) {
  const t = useThread(current ? r.id : null);
  const m = t?.messages[t.messages.length - 1];
  const words = (m?.text ?? r.snippet).split(/\s+/).length;
  return (
    <article id={`t-${r.id}`} className={`feed-item ${current ? "cur" : ""}`} onClick={onOpen}>
      <div className="flex items-center gap-2.5">
        <span className="mono d3">
          {shortTime(r.lastMessageAt)} · {Math.max(1, Math.round(words / 220))} min
        </span>
        <b className="font-semibold">{who(r.participants[0])}</b>
        <span className="mono d3">{r.participants[0]?.address}</span>
        <span className="flex-1" />
        {r.unread ? <span className="tg">new</span> : <span className="d3 text-[11.5px]">read</span>}
      </div>
      <h2 className="mt-2 mb-2 text-[20px] leading-[26px] font-semibold tracking-[-0.02em]">{r.subject}</h2>
      {current && m ? (
        <>
          <MessageBody
            messageId={m.id}
            html={m.html}
            text={m.text ?? m.snippet}
            bodyInStorage={m.bodyInStorage}
            bodyUrl={m.bodyUrl}
            bodyIncluded={m.bodyIncluded}
            attachments={m.attachments}
            allowRemote={m.imagesAllowed}
            onStats={() => undefined}
          />
          <div className="mt-3 flex gap-2">
            <Button className="s" keys={["↵"]} onClick={onOpen}>
              Open full issue
            </Button>
            {m.unsubscribe && !m.unsubscribedAt && (
              <span className="d3 self-center text-[12px]">
                <Kbd keys={["U"]} /> unsubscribe
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="m-0 max-w-[680px] text-[13.5px] leading-[21px] text-ink-soft">{r.snippet}</p>
      )}
      {current && t?.messages.length && t.messages.length > 1 && <span className="mono d3">{t.messages.length} messages · latest {longTime(r.lastMessageAt)}</span>}
    </article>
  );
}

export function FeedView({ rows, cursor, onPick, onOpen }: { rows: ThreadRow[]; cursor: number; onPick: (i: number) => void; onOpen: (i: number) => void }) {
  const current = rows[cursor];
  useEffect(() => {
    if (current) document.getElementById(`t-${current.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [current]);
  const senders = new Set(rows.map((r) => r.participants[0]?.address)).size;
  return (
    <div className="pane">
      <div className="ph">
        <span className="pt">Feed</span>
        <span className="mono d3">
          {rows.length} issues from {senders} senders · reading marks them read
        </span>
        <span className="flex-1" />
        <span className="echo-hint mono d3">
          <Kbd keys={["Space"]} /> next issue
        </span>
      </div>
      <div className="scroll">
        {rows.map((r, i) => (
          <FeedItem key={r.id} r={r} current={i === cursor} onOpen={() => (i === cursor ? onOpen(i) : onPick(i))} />
        ))}
        {!rows.length && <div className="empty d3">No newsletters waiting. They collect here instead of the inbox.</div>}
      </div>
    </div>
  );
}
