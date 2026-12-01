import { useEffect, useMemo, useRef, useState } from "react";
import { Kbd } from "../ui/kit";

export type Command = { group: string; label: string; keys?: string[]; run: () => void; hidden?: boolean };

/** Loose match: every typed word appears somewhere in the label or group, in order of words. */
export function score(c: Command, q: string): number {
  if (!q) return 1;
  const hay = `${c.label} ${c.group}`.toLowerCase();
  let s = 0;
  for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const i = hay.indexOf(w);
    if (i < 0) return 0;
    s += i === 0 || hay[i - 1] === " " ? 3 : 1;
  }
  return s;
}

/** The command line rises from the echo line. */
export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(
    () =>
      commands
        .filter((c) => !c.hidden)
        .map((c) => ({ c, s: score(c, q) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.c)
        .slice(0, 40),
    [commands, q],
  );
  useEffect(() => setHi(0), [q]);
  useEffect(() => input.current?.focus(), []);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div className="cmd" role="dialog" aria-label="Commands">
        <div className="scroll py-2" role="listbox">
          {shown.length === 0 && <div className="px-4 py-3 d3">Nothing matches “{q}”.</div>}
          {shown.map((c, i) => (
            <button key={`${c.group}-${c.label}`} className="ci" role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onClick={() => run(c)}>
              <span className="mono d3">{c.group}</span>
              <span>{c.label}</span>
              <span className="keys">{c.keys && <Kbd keys={c.keys} />}</span>
            </button>
          ))}
        </div>
      </div>
      <footer className="echo fixed right-0 bottom-0 left-0 z-50 h-[34px]" style={{ background: "var(--raised)" }}>
        <span className="echo-mode">Command</span>
        <input
          ref={input}
          value={q}
          placeholder="Type a command…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(shown.length - 1, h + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
            else if (e.key === "Enter") (e.preventDefault(), run(shown[hi]));
            else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
          }}
          aria-label="Command"
        />
        <span className="echo-hint">
          <Kbd keys={["↑", "↓"]} />
          choose
        </span>
        <span className="echo-hint">
          <Kbd keys={["↵"]} />
          run
        </span>
        <span className="echo-hint">
          <Kbd keys={["Esc"]} />
          close
        </span>
      </footer>
    </>
  );
}

const MAP: [string, string[][]][] = [
  ["Move", [["J", "next thread"], ["K", "previous thread"], ["1…4", "switch tab or split"], ["Tab", "next stream or split"], ["Shift F", "focus mode"], ["G I", "inbox"], ["G L", "reply later"], ["G X", "set aside"], ["G Z", "snoozed"], ["G R", "Screener"], ["G S", "pinned"], ["G T", "sent"], ["G D", "drafts"], ["G A", "done"], ["G !", "spam"], ["G #", "trash"], ["G P", "contacts"]]],
  ["Triage", [["E", "done"], ["L", "reply later"], ["A", "set aside"], ["H", "snooze"], ["P", "pin"], ["#", "trash"], ["!", "spam"], ["U", "mark unread"], ["M", "move to category"], ["T", "label"], ["B", "inbox from sender"], ["Z", "undo"], ["I", "load images"], ["Shift E", "clear section"], ["[ ]", "fold sections"]]],
  ["Screener", [["Y", "approve"], ["N", "block"], ["F", "into Feed"], ["R", "into Records"]]],
  ["Write", [["C", "compose"], ["R", "reply"], ["Shift R", "reply all"], ["F", "forward"], ["Ctrl ↵", "send"], ["Ctrl ⇧ ↵", "send later"], ["Ctrl ;", "template"], ["Ctrl U", "attach"], ["Esc", "keep as draft"]]],
  ["Aliases", [["Ctrl Shift A", "new alias, from any app"], ["X", "turn off"], ["Y", "copy"], ["D", "change destination"]]],
  ["Everything else", [["/", "search"], ["Ctrl S", "save search as split"], ["Space", "next issue in Feed"], ["Ctrl K", "commands"], ["Ctrl ,", "settings"], ["?", "this map"]]],
];

export function KeyMap({ onClose }: { onClose: () => void }) {
  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex max-h-[80vh] flex-col gap-5 overflow-y-auto" style={{ width: "min(860px, 100%)" }} role="dialog" aria-label="Keyboard shortcuts">
        <div className="flex items-center gap-3">
          <h1 className="m-0 flex-1 text-[26px] leading-[30px] font-semibold tracking-[-0.03em]">Every key does one thing</h1>
          <span className="k">Esc</span>
        </div>
        {MAP.map(([group, keys]) => (
          <section key={group} className="flex flex-col gap-2">
            <span className="d3">{group}</span>
            <div className="keymap">
              {keys.map(([k, label]) => (
                <div key={k + label} className="key">
                  <b>{k}</b>
                  <span>{label}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
