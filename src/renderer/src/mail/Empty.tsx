// Empty pages get a quiet version of the inbox-zero moment: a shape from the category language, one useful line, the key that fills it.
import type { ReactNode } from "react";
import { Kbd } from "../ui/kit";

export type StageShape = "ring" | "circle" | "dashed-circle" | "square" | "dashed-square" | "diamond" | "triangle" | "arrow" | "moon";

export function StageGlyph({ shape, size = 44 }: { shape: StageShape; size?: number }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  return (
    <svg className="stage-glyph" width={size} height={size} viewBox="0 0 44 44" aria-hidden>
      {shape === "ring" && (
        <>
          <circle cx="22" cy="22" r="18" {...common} />
          <circle cx="22" cy="22" r="5" fill="currentColor" />
        </>
      )}
      {shape === "circle" && <circle cx="22" cy="22" r="16" {...common} />}
      {shape === "dashed-circle" && <circle cx="22" cy="22" r="16" {...common} strokeDasharray="4 4" />}
      {shape === "square" && <rect x="7" y="7" width="30" height="30" rx="5" {...common} />}
      {shape === "dashed-square" && <rect x="7" y="7" width="30" height="30" rx="5" {...common} strokeDasharray="4 4" />}
      {shape === "diamond" && <rect x="10" y="10" width="24" height="24" rx="4" transform="rotate(45 22 22)" {...common} />}
      {shape === "triangle" && <path d="M22 7 L38 35 H6 Z" {...common} />}
      {shape === "arrow" && (
        <>
          <circle cx="22" cy="22" r="16" {...common} />
          <path d="M16 28 L28 16 M19 16 H28 V25" {...common} />
        </>
      )}
      {shape === "moon" && (
        <>
          <circle cx="22" cy="22" r="16" {...common} strokeDasharray="4 4" />
          <path d="M22 12 V22 L28 26" {...common} />
        </>
      )}
    </svg>
  );
}

/** A centered empty page. `wide` spans the whole sheet (no list, no reading pane). */
export function EmptyStage({
  shape,
  title,
  text,
  keys,
  action,
  children,
}: {
  shape: StageShape;
  title: string;
  text?: ReactNode;
  keys?: [string[], string][];
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="pane stage quiet">
      <div className="rings" aria-hidden />
      <div className="flex max-w-[400px] flex-col items-center text-center">
        <StageGlyph shape={shape} />
        <h2 className="m-0 mt-5 text-[24px] leading-[30px] font-semibold tracking-[-0.03em]">{title}</h2>
        {text && <p className="m-0 mt-2 text-[13px] leading-[20px] text-ink-soft">{text}</p>}
        {action && <div className="mt-5 flex gap-2">{action}</div>}
        {keys && keys.length > 0 && (
          <div className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[12px] text-ink-faint">
            {keys.map(([k, label]) => (
              <span key={label} className="inline-flex items-center gap-1.5">
                <Kbd keys={k} />
                {label}
              </span>
            ))}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
