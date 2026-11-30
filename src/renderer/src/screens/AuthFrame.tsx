import type { ReactNode } from "react";
import { EchoLine, TitleBar } from "../ui/kit";

/** Sign in, create account and reset share this frame: brand on the left, one task on the right. */
export function AuthFrame({ mode, say, hints, children }: { mode: string; say?: ReactNode; hints?: [string[], string][]; children: ReactNode }) {
  return (
    <div className="app">
      <TitleBar />
      <div className="flex min-h-0 px-2 md:pl-0 md:pr-2">
        <div className="sheet relative hidden flex-1 items-end overflow-hidden p-12 md:flex">
          <div className="rings pointer-events-none absolute -inset-32" aria-hidden />
          <div className="relative">
            <span
              className="mark mb-7 block"
              style={{ width: 52, height: 52, borderWidth: 2.5, background: "radial-gradient(circle, var(--ink) 0 8px, transparent 9px)" }}
            />
            <h1 className="m-0 text-[88px] leading-[80px] font-semibold tracking-[-0.04em]">
              Echo
              <br />
              Mail
            </h1>
          </div>
        </div>
        <main className="mx-auto flex w-full max-w-[460px] flex-none flex-col justify-center gap-5 overflow-y-auto px-6 py-8 sm:px-12 md:mx-0 md:w-[460px] md:px-14 md:py-10">{children}</main>
      </div>
      <EchoLine mode={mode} say={say} hints={hints} />
    </div>
  );
}

export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="m-0 flex list-none items-center gap-3 p-0 text-[11.5px] font-medium" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} className={`flex items-center gap-2 ${i === current ? "text-ink" : "text-ink-faint"}`} aria-current={i === current ? "step" : undefined}>
          <span
            className="grid h-[18px] w-[18px] place-items-center rounded-full font-mono text-[10px]"
            style={i < current ? { background: "var(--ink)", color: "var(--window)" } : { border: `1.5px solid ${i === current ? "var(--ink)" : "var(--edge)"}` }}
          >
            {i < current ? "✓" : i + 1}
          </span>
          {s}
          {i < steps.length - 1 && <span className="ml-1 h-px w-5 bg-edge" />}
        </li>
      ))}
    </ol>
  );
}
