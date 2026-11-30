import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";

export function Kbd({ keys }: { keys: string[] }) {
  return (
    <>
      {keys.map((k) => (
        <span key={k} className="k">
          {k}
        </span>
      ))}
    </>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost"; size?: "lg"; block?: boolean; keys?: string[]; busy?: boolean };
export function Button({ variant, size, block, keys, busy, children, className, disabled, ...rest }: BtnProps) {
  const cls = ["btn", variant, size, block && "block", className].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} disabled={disabled || busy} {...rest}>
      <span className="inline-flex items-center gap-2">
        {busy && <span className="spinner" aria-hidden />}
        {children}
      </span>
      {keys && (
        <span className="inline-flex gap-1">
          <Kbd keys={keys} />
        </span>
      )}
    </button>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; mono?: boolean; trailing?: ReactNode };
export function Field({ label, hint, mono, trailing, id, ...rest }: FieldProps) {
  const fid = id ?? `f-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <div>
      <label className="label" htmlFor={fid}>
        {label}
      </label>
      <div className={mono ? "inp mono" : "inp"}>
        <input id={fid} spellCheck={false} {...rest} />
        {trailing}
      </div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div className="error" role="alert">
      <span>{children}</span>
    </div>
  );
}

/** The bottom line of every screen: where you are, what just happened, which keys work. */
export function EchoLine({ mode, say, hints }: { mode: string; say?: ReactNode; hints?: [string[], string][] }) {
  return (
    <footer className="echo" role="status" aria-live="polite">
      <span className="echo-mode">{mode}</span>
      {say && <span className="echo-say">{say}</span>}
      <span className="flex-1" />
      {hints?.map(([keys, label]) => (
        <span key={label} className="echo-hint">
          <Kbd keys={keys} />
          {label}
        </span>
      ))}
    </footer>
  );
}

export function TitleBar({ crumb, children }: { crumb?: string; children?: ReactNode }) {
  const w = window.echo.window;
  return (
    <header className="titlebar">
      <span className="mark" />
      <b className="font-semibold tracking-tight">EchoMail</b>
      {crumb && <span className="mono text-ink-faint">{crumb}</span>}
      <span className="flex-1" />
      {children}
      <button className="winbtn" aria-label="Minimize" onClick={w.minimize}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M1 5h8" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="winbtn" aria-label="Maximize" onClick={w.toggleMaximize}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="winbtn" aria-label="Close" onClick={w.close}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
    </header>
  );
}

/** Runs `fn` on the given key (with optional Ctrl/Cmd), ignoring typing in fields unless `inFields`. */
export function useKey(key: string, fn: () => void, opts: { mod?: boolean; inFields?: boolean; enabled?: boolean } = {}) {
  useEffect(() => {
    if (opts.enabled === false) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!!opts.mod !== mod || e.key.toLowerCase() !== key.toLowerCase()) return;
      const t = e.target as HTMLElement;
      if (!opts.inFields && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, fn, opts.mod, opts.inFields, opts.enabled]);
}
