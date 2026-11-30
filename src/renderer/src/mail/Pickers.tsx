// Small keyboard-first pickers: snooze / send-later time, category, label.
import { useEffect, useMemo, useRef, useState } from "react";
import { parseWhen, presets } from "../../../../convex/lib/when";
import { longTime } from "../lib/format";
import type { Kind } from "../lib/mail";
import { Kbd } from "../ui/kit";

export const KINDS: { kind: Kind; label: string; key: string }[] = [
  { kind: "person", label: "People", key: "1" },
  { kind: "update", label: "Updates", key: "2" },
  { kind: "newsletter", label: "Newsletters", key: "3" },
  { kind: "record", label: "Records", key: "4" },
];

function Dialog({ title, onClose, children, width = 420 }: { title: string; onClose: () => void; children: React.ReactNode; width?: number }) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex flex-col gap-3" style={{ width: `min(${width}px, 100%)` }} role="dialog" aria-label={title}>
        <div className="flex items-center gap-3">
          <b className="flex-1 font-semibold">{title}</b>
          <span className="k">Esc</span>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Choose a time: four presets on 1–4, or type "fri 9am", "3d", "2026-12-24 10:00". */
export function WhenPicker({ title, onPick, onClose, extra }: { title: string; onPick: (at: number, label: string) => void; onClose: () => void; extra?: React.ReactNode }) {
  const tz = new Date().getTimezoneOffset();
  const now = useMemo(() => Date.now(), []);
  const ps = useMemo(() => presets(now, tz), [now, tz]);
  const [typed, setTyped] = useState("");
  const [hi, setHi] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const parsed = typed ? parseWhen(typed, Date.now(), tz) : null;
  useEffect(() => input.current?.focus(), []);
  const pick = (at: number, label: string) => {
    onClose();
    onPick(at, label);
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none" role="listbox">
        {ps.map((p, i) => (
          <button key={p.key} role="option" aria-selected={!typed && i === hi} onMouseEnter={() => setHi(i)} onClick={() => pick(p.at, p.label.toLowerCase())}>
            <span className="k">{p.key}</span>
            <span className="flex-1">{p.label}</span>
            <span className="mono d3">{longTime(p.at)}</span>
          </button>
        ))}
      </div>
      <div className="inp">
        <input
          ref={input}
          value={typed}
          placeholder="or type: fri 9am, 3d, 2026-12-24 10:00"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            const preset = ps.find((p) => p.key === e.key);
            if (!typed && preset) (e.preventDefault(), pick(preset.at, preset.label.toLowerCase()));
            else if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(ps.length - 1, h + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
            else if (e.key === "Enter") {
              e.preventDefault();
              if (typed && parsed && parsed > Date.now()) pick(parsed, longTime(parsed));
              else if (!typed) pick(ps[hi].at, ps[hi].label.toLowerCase());
            } else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
          }}
          aria-label="When"
        />
      </div>
      <div className="mono d3 h-4">{typed ? (parsed && parsed > Date.now() ? longTime(parsed) : "I don't understand that time yet") : ""}</div>
      {extra}
    </Dialog>
  );
}

/** M: move to another category (tab). Space toggles "every message from this sender". */
export function KindPicker({ current, onPick, onClose }: { current: Kind; onPick: (k: Kind, forSender: boolean) => void; onClose: () => void }) {
  const [forSender, setForSender] = useState(true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = KINDS.find((x) => x.key === e.key);
      if (k) (e.preventDefault(), onClose(), onPick(k.kind, forSender));
      else if (e.key === " ") (e.preventDefault(), setForSender((f) => !f));
      else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [forSender, onClose, onPick]);
  return (
    <Dialog title="Move to" onClose={onClose} width={360}>
      <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none">
        {KINDS.map((k) => (
          <button key={k.kind} aria-selected={k.kind === current} onClick={() => (onClose(), onPick(k.kind, forSender))}>
            <span className="k">{k.key}</span>
            <i className={`g x ${k.kind}`} />
            <span className="flex-1">{k.label}</span>
          </button>
        ))}
      </div>
      <button className="flex items-center gap-2.5 border-0 bg-transparent p-0 text-left text-[12.5px] text-ink-soft" onClick={() => setForSender((f) => !f)}>
        <span className={`sw ${forSender ? "on" : ""}`} />
        Also for future mail from this sender
        <span className="flex-1" />
        <Kbd keys={["Space"]} />
      </button>
    </Dialog>
  );
}

/** T: add a label (type a new one or pick), or remove one with a leading minus. */
export function LabelPicker({ current, known, onDone, onClose }: { current: string[]; known: string[]; onDone: (add: string[], remove: string[]) => void; onClose: () => void }) {
  const [v, setV] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const q = v.replace(/^-/, "").trim().toLowerCase();
  const options = [...new Set([...current, ...known])].filter((l) => !q || l.toLowerCase().includes(q)).slice(0, 8);
  const apply = (label: string) => {
    onClose();
    if (current.some((c) => c.toLowerCase() === label.toLowerCase()) || v.startsWith("-")) onDone([], [label]);
    else onDone([label], []);
  };
  return (
    <Dialog title="Label" onClose={onClose} width={380}>
      <div className="inp">
        <input
          ref={input}
          value={v}
          placeholder="New or existing label"
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && q) (e.preventDefault(), apply(options.find((o) => o.toLowerCase() === q) ?? v.replace(/^-/, "").trim()));
            else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
          }}
          aria-label="Label"
        />
      </div>
      <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none">
        {options.map((l) => (
          <button key={l} onClick={() => apply(l)}>
            <span className="flex-1">{l}</span>
            <span className="d3">{current.some((c) => c.toLowerCase() === l.toLowerCase()) ? "remove" : "add"}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
