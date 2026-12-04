// Highlights: a flight, stay, parcel or order read from the mail's own structured data, shown as a card and a row chip.
import { useMail } from "../lib/mail";
import { Button } from "../ui/kit";

export type Highlight = { type: string; title: string; start?: number; end?: number; place?: string; code?: string; codeLabel?: string; detail?: string; url?: string; provider?: string };

const WORD: Record<string, string> = { flight: "Flight", train: "Train", bus: "Bus", car: "Rental car", stay: "Stay", event: "Reservation", parcel: "Parcel", order: "Order" };

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
/** Dates without a time (check-in, a delivery day) arrive as midnight UTC: show just the day. */
const dateOnly = (t: number) => new Date(t).getUTCHours() === 0 && new Date(t).getUTCMinutes() === 0;
const when = (t: number) => (dateOnly(t) ? new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : `${day(t)}, ${clock(t)}`);

/** "in 5 days", "tomorrow", "today", "2 days ago": how far away it is, which is what people check first. */
export function relative(t: number, now = Date.now()): string {
  const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  if (d === -1) return "yesterday";
  return d > 0 ? `in ${d} days` : `${-d} days ago`;
}

/** The short form on a list row: "Flight · Wed, Dec 9, 09:40". */
export function HighlightChip({ h }: { h: Highlight }) {
  const at = h.type === "parcel" ? (h.end ?? h.start) : h.start;
  const past = at !== undefined && at < Date.now() - 86_400_000;
  return (
    <span className={`tg hl ${past ? "past" : ""}`} title={h.title}>
      <i className={`hlg ${h.type}`} aria-hidden />
      {WORD[h.type] ?? "Highlight"}
      {at !== undefined && <span className="mono">{dateOnly(at) ? when(at) : `${day(at)} ${clock(at)}`}</span>}
    </span>
  );
}

export function HighlightCard({ h }: { h: Highlight }) {
  const { say } = useMail();
  const at = h.type === "parcel" ? (h.end ?? h.start) : h.start;
  return (
    <div className="card kx hl-card">
      <div className="flex items-start gap-3">
        <span className={`hl-badge ${h.type}`} aria-hidden>
          <i className={`hlg ${h.type}`} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="eyebrow">
            {WORD[h.type] ?? "Highlight"}
            {h.provider ? ` · ${h.provider}` : ""}
          </span>
          <b className="truncate text-[15px] font-semibold">{h.title}</b>
          {h.place && h.place !== h.title.split(" · ").pop() && <span className="d2 truncate">{h.place}</span>}
        </div>
        {at !== undefined && <span className={`tg ${at >= Date.now() - 86_400_000 ? "x" : "h"}`}>{relative(at)}</span>}
      </div>
      <div className="hl-grid">
        {h.start !== undefined && (
          <div>
            <span className="label m-0">{h.type === "parcel" ? "Expected from" : h.type === "stay" ? "Check in" : h.type === "order" ? "Ordered" : "Leaves"}</span>
            <b className="mono">{when(h.start)}</b>
          </div>
        )}
        {h.end !== undefined && (
          <div>
            <span className="label m-0">{h.type === "parcel" ? "Arrives by" : h.type === "stay" ? "Check out" : "Arrives"}</span>
            <b className="mono">{when(h.end)}</b>
          </div>
        )}
        {h.code && (
          <div>
            <span className="label m-0">{h.codeLabel ?? "Number"}</span>
            <button className="hl-code" title="Copy" onClick={() => (window.echo.copy(h.code!), say(`Copied ${h.code}`))}>
              {h.code}
              <span className="d3 text-[11px] font-normal">copy</span>
            </button>
          </div>
        )}
        {h.detail && (
          <div>
            <span className="label m-0">{h.type === "order" ? "Total" : "Details"}</span>
            <b>{h.detail}</b>
          </div>
        )}
      </div>
      {h.url && (
        <div className="flex items-center gap-2">
          <Button className="s" onClick={() => window.echo.openExternal(h.url!)} title={h.url}>
            {h.type === "parcel" ? "Track" : h.type === "order" ? "View order" : "Manage booking"}
          </Button>
          <span className="mono d3 truncate">{new URL(h.url).host}</span>
        </div>
      )}
    </div>
  );
}
