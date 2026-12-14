// Settings › Usage and limits. Limits stay out of sight everywhere else until usage passes the line picked here.
import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { ago, fileSize } from "../lib/format";
import { useMail } from "../lib/mail";
import { Button } from "../ui/kit";

const fmt = (n: number) => n.toLocaleString();

function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

/** 100 cells for Free's daily 100: filled = used, outlined = past the warning line. */
function DayCells({ used, limit, line }: { used: number; limit: number; line: number }) {
  const cells = Array.from({ length: limit }, (_, i) => (i < used ? "f" : i >= Math.round((limit * line) / 100) ? "w" : ""));
  return (
    <div className="cells" aria-label={`${used} of ${limit} used today`}>
      {cells.map((c, i) => (
        <i key={i} className={c} />
      ))}
    </div>
  );
}

function Meter({ used, limit }: { used: number; limit: number }) {
  return (
    <span className="meter" aria-hidden>
      <i style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
    </span>
  );
}

export function UsageSection() {
  const { token, attempt, say } = useMail();
  const u = useQuery(api.usage.get, { sessionToken: token });
  const s = useQuery(api.settings.get, { sessionToken: token });
  const update = useMutation(api.settings.update);
  const refreshUsage = useAction(api.usageActions.refresh);
  const [checking, setChecking] = useState(false);
  if (!u || !s) return null;

  // A read, not a send: Resend counts emails toward the quota, not API calls.
  const check = async () => {
    setChecking(true);
    try {
      const r = await attempt(() => refreshUsage({ sessionToken: token }));
      if (!r) return;
      if (!r.ok) say(r.error);
      else say(r.reported ? "Usage refreshed from Resend" : "Resend didn't report usage on that check. It updates with your next send.");
    } finally {
      setChecking(false);
    }
  };
  const line = s.usageWarnAt ?? 80;

  return (
    <>
      <div className="usage-card">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-faint">
          <span>Plan detected from Resend</span>
          <span className="tg x">{u.plan === "free" ? "Free" : u.plan === "paid" ? "Paid" : "Not seen yet"}</span>
          <span className="flex-1" />
          {u.daily && <span className="mono">resets in {duration(u.daily.resetsIn)}</span>}
          <Button className="s" busy={checking} onClick={() => void check()} title="Ask Resend for current usage. Doesn't use any of your quota.">
            Refresh
          </Button>
        </div>
        {u.daily ? (
          <>
            <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="usage-big">
                {u.daily.used}
                <span className="d3"> / {u.daily.limit}</span>
              </span>
              <span className="text-ink-soft">today</span>
            </div>
            <p className="m-0 mt-1 text-[12px] text-ink-soft">Sent and received both count. Free accounts stop receiving at {u.daily.limit}.</p>
            <div className="mt-4">
              <DayCells used={u.daily.used} limit={u.daily.limit} line={line} />
            </div>
            <div className="mt-2.5 flex gap-4 text-[11.5px] text-ink-faint">
              <span className="inline-flex items-center gap-1.5">
                <i className="cell-key f" /> used
              </span>
              <span className="inline-flex items-center gap-1.5">
                <i className="cell-key w" /> past your warning line
              </span>
            </div>
          </>
        ) : (
          <p className="m-0 mt-3 text-[12.5px] leading-[19px] text-ink-soft">
            {u.plan === "paid"
              ? "Paid plans have no daily cap. Resend reports this month's use, below."
              : "Nothing measured yet. Press Refresh, or usage shows up after EchoMail's next call to Resend."}
          </p>
        )}
        {u.stopped && (
          <div className="error mt-4">
            Resend stopped {u.stopped.kind === "daily" ? "today's" : "this month's"} mail {ago(u.stopped.at)}.{" "}
            {u.stopped.kind === "daily" ? "It starts again at midnight UTC." : "Upgrade in Resend or wait for the next cycle."}
          </div>
        )}
      </div>

      <div className="mt-2">
        <div className="row-setting">
          <span className="w-[180px] flex-none font-medium">This month</span>
          {u.monthly ? (
            <>
              {u.monthly.limit && <Meter used={u.monthly.used} limit={u.monthly.limit} />}
              <span className="mono ml-auto">
                {fmt(u.monthly.used)}
                {u.monthly.limit ? <span className="d3"> / {fmt(u.monthly.limit)}</span> : null}
              </span>
            </>
          ) : (
            <span className="d3 ml-auto">Not reported yet</span>
          )}
        </div>
        <div className="row-setting">
          <div className="flex w-[180px] flex-none flex-col gap-0.5">
            <span className="font-medium">Requests per second</span>
          </div>
          <span className="flex-1 text-[12px] text-ink-soft">Browsing never calls Resend. Only send, receive and setup do.</span>
          <span className="mono">{u.rate ? <>{u.rate.used}<span className="d3"> / {u.rate.limit}</span></> : <span className="d3">–</span>}</span>
        </div>
        <div className="row-setting">
          <span className="w-[180px] flex-none font-medium">Storage</span>
          <span className="flex-1 text-[12px] text-ink-soft">Attachments, in your own storage. No limit set.</span>
          <span className="mono">
            {u.storage.partial ? "≥ " : ""}
            {fileSize(u.storage.bytes)}
          </span>
        </div>
      </div>

      <h2 className="m-0 mt-8 mb-1 text-[13px] font-semibold">When to tell you</h2>
      <div className="row-setting">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">Warn in the echo line at</span>
          <span className="text-[12px] text-ink-soft">Limits stay out of sight until you get close. Below this, nothing shows anywhere else.</span>
        </div>
        <div className="seg" role="tablist" aria-label="Warning line">
          {[70, 80, 90].map((v) => (
            <button key={v} role="tab" aria-selected={line === v} onClick={() => void attempt(() => update({ sessionToken: token, usageWarnAt: v })).then(() => say(`You'll hear about limits at ${v}%`))}>
              {v}%
            </button>
          ))}
        </div>
      </div>
      <div className="row-setting">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">Notify me before receiving stops</span>
          <span className="text-[12px] text-ink-soft">A desktop notification when only 5 emails are left today.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={s.notifyLowQuota !== false}
          aria-label="Notify me before receiving stops"
          className={`sw ${s.notifyLowQuota !== false ? "on" : ""}`}
          onClick={() => void attempt(() => update({ sessionToken: token, notifyLowQuota: s.notifyLowQuota === false }))}
        />
      </div>
      {u.seenAt && <p className="m-0 mt-4 text-[11.5px] text-ink-faint">Updated live from Resend's responses · last {ago(u.seenAt)}</p>}
    </>
  );
}
