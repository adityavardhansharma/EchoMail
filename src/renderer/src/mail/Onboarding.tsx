// Six keys, learned on a sample inbox. Nothing here touches real mail.
import { useEffect, useState } from "react";
import { Kbd } from "../ui/kit";
import { Glyph } from "./ThreadList";

type Sample = { id: number; from: string; subject: string; time: string; kind: string; unread: boolean };
const SAMPLE: Sample[] = [
  { id: 1, from: "Maya Chen", subject: "Q1 launch plan, final review", time: "10:42", kind: "person", unread: true },
  { id: 2, from: "Orbit CI", subject: "Build #4821 passed on main", time: "09:30", kind: "update", unread: true },
  { id: 3, from: "Priya Raman", subject: "Coffee next week?", time: "08:51", kind: "person", unread: true },
  { id: 4, from: "Fieldnotes Weekly", subject: "Issue 112: The quiet power of defaults", time: "08:30", kind: "newsletter", unread: false },
  { id: 5, from: "Lumen Coffee", subject: "Receipt for order #10442", time: "Yesterday", kind: "record", unread: false },
];

const LESSONS = [
  { key: "j", label: "next", title: "Move down", text: "J moves the cursor to the next thread. K goes back up." },
  { key: "e", label: "done", title: "Mark it done", text: "E clears the thread from your inbox. It stays searchable forever." },
  { key: "z", label: "undo", title: "Take it back", text: "Z undoes the last thing. The echo line at the bottom always says what just happened." },
  { key: "l", label: "reply later", title: "Reply later", text: "L sets a thread aside to answer in one pass. Replying clears it." },
  { key: "/", label: "search", title: "Find anything", text: "Slash opens search. Try from:, has:attachment or before: there." },
  { key: "mod+k", label: "commands", title: "Everything else", text: "Ctrl K opens the command line. Every action lives there, with its key." },
];

export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [rows, setRows] = useState(SAMPLE);
  const [cursor, setCursor] = useState(0);
  const [history, setHistory] = useState<Sample[][]>([]);
  const [echo, setEcho] = useState("Press the key shown");
  const lesson = LESSONS[step];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return onDone();
      const name = (e.ctrlKey || e.metaKey ? "mod+" : "") + e.key.toLowerCase();
      if (!lesson) return;
      if (name === "k" && step === 0) return setCursor((c) => Math.max(0, c - 1));
      if (name !== lesson.key) return setEcho(`That was ${e.key.length === 1 ? e.key.toUpperCase() : e.key}. This lesson wants ${lesson.key.replace("mod+", "Ctrl ").toUpperCase()}`);
      if (name === "j") setCursor((c) => Math.min(rows.length - 1, c + 1));
      if (name === "e" || name === "l") {
        setHistory((h) => [...h, rows]);
        setRows((r) => r.filter((_, i) => i !== cursor));
        setEcho(name === "e" ? `Done “${rows[cursor]?.subject}” · Z undo` : `Reply later “${rows[cursor]?.subject}”`);
      }
      if (name === "z" && history.length) {
        setRows(history[history.length - 1]);
        setHistory((h) => h.slice(0, -1));
        setEcho("Undone");
      }
      if (name === "/" || name === "mod+k") setEcho(name === "/" ? "Search opens here in the real inbox" : "The command line rises from the echo line");
      if (step === LESSONS.length - 1) return onDone();
      setStep((s) => s + 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cursor, history, lesson, onDone, rows, step]);

  return (
    <div className="fixed inset-0 z-50 grid bg-window" style={{ gridTemplateRows: "40px minmax(0,1fr) 34px" }}>
      <header className="titlebar">
        <span className="mark" />
        <b className="font-semibold tracking-tight">EchoMail</b>
        <span className="mono text-ink-faint">/ lesson · sample inbox, your mail is untouched</span>
      </header>
      <div className="flex min-h-0 flex-col gap-2 px-2 md:flex-row md:gap-0">
        <aside className="flex w-full flex-none flex-row flex-wrap gap-2 px-3 py-2 md:w-[220px] md:flex-col md:gap-1.5 md:py-4">
          <span className="d3 mb-1 w-full md:w-auto">Six keys</span>
          {LESSONS.map((l, i) => (
            <div key={l.key} className={`flex items-center gap-2.5 ${i === step ? "" : i < step ? "d3" : "text-ink-soft"}`}>
              <Kbd keys={[l.key.replace("mod+", "Ctrl ").toUpperCase()]} />
              <span>{l.label}</span>
              {i < step && <span className="ml-auto mono d3">✓</span>}
            </div>
          ))}
        </aside>
        <main className="sheet flex min-w-0 flex-1 flex-col md:flex-row">
          <div className="pane list">
            <div className="ph">
              <span className="pt">Sample inbox</span>
            </div>
            <div className="pt-1.5">
              {rows.map((r, i) => (
                <div key={r.id} className={`r ${r.unread ? "u" : ""} ${i === cursor ? "cur sel" : ""}`}>
                  <Glyph kind={r.kind} />
                  <div className="a">
                    <span className="f">{r.from}</span>
                    <span className="mono d3 t">{r.time}</span>
                  </div>
                  <div className="b">
                    <b>{r.subject}</b>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="pane relative grid place-items-center">
            <div className="rings pointer-events-none absolute inset-0" aria-hidden />
            {lesson && (
              <div className="relative flex max-w-[380px] flex-col items-center gap-4 text-center">
                <div className="key" style={{ minHeight: 84, minWidth: 96, justifyContent: "center", flexDirection: "column", background: "linear-gradient(var(--primary-top), var(--primary))", color: "var(--on-primary)", borderColor: "transparent" }}>
                  <b style={{ fontSize: 22 }}>{lesson.key.replace("mod+", "Ctrl ").toUpperCase()}</b>
                  <span style={{ color: "inherit", opacity: 0.7 }}>press it</span>
                </div>
                <h1 className="m-0 text-[28px] font-semibold tracking-[-0.03em]">{lesson.title}</h1>
                <p className="m-0 text-[13.5px] leading-[21px] text-ink-soft">{lesson.text}</p>
              </div>
            )}
          </div>
        </main>
      </div>
      <footer className="echo">
        <span className="echo-mode">Lesson {step + 1}/6</span>
        <span className="echo-say">{echo}</span>
        <span className="flex-1" />
        <span className="echo-hint">
          <Kbd keys={["Esc"]} />
          skip lessons
        </span>
      </footer>
    </div>
  );
}
