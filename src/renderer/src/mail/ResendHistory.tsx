// Earlier mail from Resend, per address: the Fetch button, the live progress under an address, and the sentence on
// the echo line when a fetch ends (from any screen). State lives in convex/history.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago } from "../lib/format";
import { useMail } from "../lib/mail";
import { Button } from "../ui/kit";

export type HistoryRun = FunctionReturnType<typeof api.history.latest>[number];

const ACTIVE = new Set(["queued", "scanning", "fetching"]);
export const isRunning = (r: HistoryRun | undefined): boolean => !!r && ACTIVE.has(r.status);
const n = (x: number) => x.toLocaleString();
const emails = (x: number) => `${n(x)} ${x === 1 ? "email" : "emails"}`;
const local = (address: string) => `${address.split("@")[0]}@`;

/** Latest run per address, keyed by address id. One shared subscription (Convex dedupes identical queries). */
export function useHistoryRuns(): Map<Id<"addresses">, HistoryRun> {
  const { token } = useMail();
  const runs = useQuery(api.history.latest, { sessionToken: token });
  return useMemo(() => new Map((runs ?? []).map((r) => [r.addressId, r] as const)), [runs]);
}

/** What a finished run says on the echo line. Null when there's nothing worth interrupting for. */
export function finishedSentence(r: HistoryRun): string | null {
  if (r.status === "failed") return `Fetching ${r.address}'s mail from Resend stopped: ${r.error ?? "something went wrong"}`;
  if (r.status !== "done") return null;
  if (r.imported === 0) return r.trigger === "manual" ? `Nothing new for ${r.address} in Resend. It keeps the last 30 days.` : null;
  const parts = [r.received && `${n(r.received)} received`, r.sent && `${n(r.sent)} sent`].filter(Boolean).join(", ");
  return `${emails(r.imported)} came over from Resend to ${r.address}${parts ? ` (${parts})` : ""}`;
}

/** Says when a fetch ends, wherever the person is. Mounted once, in the shell. */
export function useHistoryAnnouncements() {
  const { say } = useMail();
  const runs = useHistoryRuns();
  const prev = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const now = new Map([...runs.values()].map((r) => [r.id as string, r.status]));
    if (prev.current) {
      for (const r of runs.values()) {
        const was = prev.current.get(r.id);
        if (was && ACTIVE.has(was) && !ACTIVE.has(r.status)) {
          const s = finishedSentence(r);
          if (s) say(s);
        }
      }
    }
    prev.current = now; // the first snapshot only sets the baseline: nothing is announced on launch
  }, [runs, say]);
}

// ---------- icons: 12px, 1.3 stroke, round caps (the window controls' family) ----------

function Icon({ d, label }: { d: string; label?: string }) {
  return (
    <svg className="hist-ico" width="12" height="12" viewBox="0 0 12 12" aria-hidden={!label} aria-label={label} role={label ? "img" : undefined}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
/** An arrow into a tray: bring mail in. */
const FETCH = "M6 1.6v6.1M3.6 5.4 6 7.8l2.4-2.4M1.8 8.6v1.1c0 .4.3.7.7.7h7c.4 0 .7-.3.7-.7V8.6";
const CHECK = "M2.6 6.3 4.9 8.6 9.4 3.6";
const RETRY = "M9.6 4.4A4 4 0 1 0 10 7M9.8 1.8v2.8H7";

/** The echo mark, listening: a dot with rings going out. */
function EchoPulse() {
  return (
    <span className="echo-pulse" aria-hidden>
      <i />
      <i />
      <b />
    </span>
  );
}

// ---------- in the address row ----------

/** The right-hand side of an address row: last result, and Fetch / Fetch again / Retry. */
export function HistoryControl({ addressId, address, run }: { addressId: Id<"addresses">; address: string; run: HistoryRun | undefined }) {
  const { token, attempt } = useMail();
  const start = useMutation(api.history.start);
  const fetch = () => void attempt(() => start({ sessionToken: token, addressId }));
  if (isRunning(run)) return null; // the panel below the row has it
  if (run?.status === "failed")
    return (
      <span className="flex items-center gap-2">
        <span className="hist-chip bad" title={run.error ?? undefined}>
          <span className="hist-diamond" aria-hidden />
          <span className="hist-lbl">Fetch stopped</span>
        </span>
        <Button className="s" onClick={fetch} aria-label={`Retry fetching from Resend for ${address}`}>
          <Icon d={RETRY} />
          <span className="hist-lbl">Retry</span>
        </Button>
      </span>
    );
  const done = run?.status === "done";
  const title = done
    ? [
        `Fetched ${ago(run.finishedAt ?? run.startedAt)}`,
        `${n(run.received)} received, ${n(run.sent)} sent`,
        run.duplicates ? `${n(run.duplicates)} already here` : "",
        run.failed ? `${n(run.failed)} couldn't be read` : "",
        run.note ?? "",
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  return (
    <span className="flex items-center gap-2">
      {done && (run.imported > 0 || run.trigger === "manual") && (
        <span className="hist-chip" title={title}>
          <Icon d={CHECK} />
          {run.imported ? (
            <span>
              {n(run.imported)}
              <span className="hist-lbl"> from Resend</span>
            </span>
          ) : (
            <span className="hist-lbl">Up to date</span>
          )}
        </span>
      )}
      <Button
        variant="ghost"
        className={`s ${done ? "reveal" : ""}`}
        onClick={fetch}
        title={`Bring over ${local(address)}'s last 30 days from Resend`}
        aria-label={`${done ? "Fetch again" : "Fetch history"} for ${address}`}
      >
        <Icon d={FETCH} />
        <span className="hist-lbl">{done ? "Fetch again" : "Fetch history"}</span>
      </Button>
    </span>
  );
}

/** Under the address row while a fetch runs: what it's doing, how far, and Stop. */
export function HistoryPanel({ run }: { run: HistoryRun }) {
  const { token, attempt } = useMail();
  const cancel = useMutation(api.history.cancel);
  // Smooth, never-backwards progress: found can still grow while fetching is under way in the same render.
  const pct = run.status === "fetching" && run.found ? Math.min(100, Math.round((run.done / run.found) * 100)) : null;
  const [shown, setShown] = useState(pct ?? 0);
  useEffect(() => setShown((s) => (pct == null ? 0 : Math.max(s, pct))), [pct]);

  const title = run.status === "queued" ? "Waiting its turn" : run.status === "scanning" ? "Looking through Resend" : "Bringing mail over";
  const meta =
    run.status === "queued"
      ? "Another address is fetching. This one starts right after."
      : run.status === "scanning"
        ? `${run.phase === "received" ? "Received" : "Sent"} mail · ${n(run.scanned)} checked · ${n(run.found)} for ${local(run.address)}`
        : `${n(run.done)} of ${n(run.found)}${run.received || run.sent ? ` · ${n(run.received)} received · ${n(run.sent)} sent` : ""}`;

  return (
    <div className="hist" data-state={run.status}>
      <EchoPulse />
      <div className="hist-body">
        <div className="hist-line">
          <span className="font-medium" role="status" aria-live="polite">
            {title} <span className="sr-only">for {run.address}</span>
          </span>
          {pct != null && <span className="mono d3">{shown}%</span>}
        </div>
        <div className={`hist-bar ${pct == null ? "indet" : ""}`} aria-hidden>
          <i style={pct == null ? undefined : { width: `${Math.max(2, shown)}%` }} />
        </div>
        <span className="mono d3 hist-meta">{meta}</span>
      </div>
      <Button variant="ghost" className="s" onClick={() => void attempt(() => cancel({ sessionToken: token, runId: run.id }))}>
        Stop
      </Button>
    </div>
  );
}

/** A finished fetch lights its row up once, so the eye finds where the mail went. */
export function useJustFinished(run: HistoryRun | undefined): boolean {
  const [flash, setFlash] = useState(false);
  const was = useRef(run?.status);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = run?.status;
    if (before && ACTIVE.has(before) && run?.status === "done" && run.imported > 0) {
      setFlash(true);
      if (timer.current) clearTimeout(timer.current);
      // Not tied to this effect's cleanup: a new run starting mid-flash must not leave the row lit.
      timer.current = setTimeout(() => setFlash(false), 1600);
    }
  }, [run?.status, run?.imported]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return flash;
}
