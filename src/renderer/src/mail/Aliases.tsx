// Aliases: private addresses per service. X turns one off, Y copies, D changes where it delivers.
import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { useQuery } from "convex-helpers/react/cache";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote } from "../ui/kit";
import { NothingOpen, StageGlyph } from "./Empty";

type AliasList = NonNullable<FunctionReturnType<typeof api.aliases.list>>;
type Alias = AliasList["aliases"][number];
export type Delivery = { toAddressId: Id<"addresses"> | null; toKind: "newsletter" | null; forwardTo: Id<"forwardDestinations">[] };

/** Inbox, the Feed, or verified outside mailboxes. Keys 1…n pick; outside mailboxes can be combined with an inbox. */
export function DeliveryPicker({ value, onChange, keys = true }: { value: Delivery; onChange: (d: Delivery) => void; keys?: boolean }) {
  const { token, say } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const outside = useQuery(api.aliases.destinations, { sessionToken: token }) ?? [];
  const add = useMutation(api.aliases.addDestination);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = [
    ...addresses.map((a) => ({ key: `a:${a.id}`, label: a.address, note: "inbox", on: value.toAddressId === a.id && value.toKind !== "newsletter", pick: () => onChange({ ...value, toAddressId: a.id, toKind: null }) })),
    ...(addresses[0]
      ? [{ key: "feed", label: "Feed", note: "readable newsletter stream", on: value.toKind === "newsletter", pick: () => onChange({ ...value, toAddressId: value.toAddressId ?? addresses[0].id, toKind: "newsletter" as const }) }]
      : []),
    ...outside.map((d) => {
      const on = value.forwardTo.includes(d.id);
      return {
        key: `d:${d.id}`,
        label: `${d.email} ↗`,
        note: d.verified ? "outside mailbox · forwarded" : "waiting for confirmation",
        on,
        pick: () => (d.verified ? onChange({ ...value, forwardTo: on ? value.forwardTo.filter((x) => x !== d.id) : [...value.forwardTo, d.id] }) : say(`Open the link we sent to ${d.email} first`)),
      };
    }),
  ];
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      const n = Number(e.key);
      if (n >= 1 && n <= options.length) (e.preventDefault(), options[n - 1].pick());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className="flex flex-col gap-2">
      <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none">
        {options.map((o, i) => (
          <button key={o.key} type="button" aria-selected={o.on} onClick={o.pick}>
            <span className="k">{i + 1}</span>
            <span className={`st ${o.on ? "ok" : "none"}`} />
            <span className="mono flex-1 truncate">{o.label}</span>
            <span className="d3">{o.note}</span>
          </button>
        ))}
      </div>
      {adding === null ? (
        <button type="button" className="d3 self-start border-0 bg-transparent p-0 text-[12px]" onClick={() => setAdding("")}>
          + forward to an outside mailbox
        </button>
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await add({ sessionToken: token, email: adding });
              say(`Sent a confirmation link to ${adding}. It can receive forwards once you open it`);
              setAdding(null);
              setError(null);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          <span className="inp flex-1">
            <input autoFocus placeholder="you@gmail.com" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Outside mailbox" />
          </span>
          <Button type="submit" className="s">
            Send link
          </Button>
        </form>
      )}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

/** Ctrl+Shift+A from anywhere: a fresh name, a label, where it goes. Done copies it. */
export function NewAliasSheet({ onClose, onCreated }: { onClose: () => void; onCreated?: (id: Id<"aliases">) => void }) {
  const { token, say } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const aliasData = useQuery(api.aliases.list, { sessionToken: token });
  const domains = aliasData?.domains ?? [];
  const [domainId, setDomainId] = useState<Id<"domains"> | undefined>(undefined);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const suggestion = useQuery(api.aliases.suggestName, { sessionToken: token, domainId, seed });
  const create = useMutation(api.aliases.create);
  const [custom, setCustom] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [delivery, setDelivery] = useState<Delivery>({ toAddressId: null, toKind: null, forwardTo: [] });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!delivery.toAddressId && !delivery.forwardTo.length && addresses[0]) setDelivery((d) => ({ ...d, toAddressId: addresses[0].id }));
  }, [addresses, delivery]);
  const local = custom ?? suggestion?.address.split("@")[0] ?? "";
  const domain = suggestion?.domain ?? "";

  const done = async () => {
    if (!local || busy) return;
    setBusy(true);
    try {
      const r = await create({
        sessionToken: token,
        domainId: suggestion?.domainId,
        local,
        suggested: custom === null,
        label: label || "Untitled",
        toAddressId: delivery.toAddressId ?? undefined,
        toKind: delivery.toKind ?? undefined,
        forwardTo: delivery.forwardTo,
      });
      window.echo.copy(r.address);
      say(`${r.address} copied. Use it for ${label || "anything"}`);
      onCreated?.(r.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement).tagName === "INPUT";
      if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
      else if (e.key === "Enter") (e.preventDefault(), e.stopPropagation(), void done());
      else if (!inField && e.key.toLowerCase() === "r") (e.preventDefault(), setCustom(null), setSeed((s) => s + 7919));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex flex-col gap-4" style={{ width: "min(520px, 100%)" }} role="dialog" aria-label="New alias">
        <div className="flex items-center gap-3">
          <span className="mono d3 flex-1">Any app · Ctrl Shift A</span>
          <span className="k">Esc</span>
        </div>
        <b className="text-[15px] font-semibold">New alias</b>
        {suggestion === null ? (
          <div className="note">Add and verify a domain first. A subdomain like relay.yourdomain.com keeps aliases apart from your real addresses.</div>
        ) : (
          <div className="card flex items-center gap-2 px-3.5 py-3">
            <input
              className="mono min-w-0 flex-1 border-0 bg-transparent text-[17px] font-medium text-ink outline-none"
              value={local}
              onChange={(e) => setCustom(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
              aria-label="Alias name"
              spellCheck={false}
            />
            <span className="mono d3 text-[14px]">@{domain}</span>
          </div>
        )}
        <div className="flex items-center gap-3 text-[12px] text-ink-soft">
          <span className="flex-1">{custom === null ? "A random name. Type over it for a custom one." : "Custom name."}</span>
          <Button className="s ghost" keys={["R"]} onClick={() => (setCustom(null), setSeed((s) => s + 7919))}>
            New name
          </Button>
        </div>
        {domains.length > 1 && (
          <div>
            <span className="label">Domain</span>
            <div className="seg w-fit">
              {domains.map((d) => (
                <button key={d.id} type="button" aria-selected={(domainId ?? suggestion?.domainId) === d.id} onClick={() => setDomainId(d.id)}>
                  {d.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <span className="label">What is it for</span>
          <div className="inp">
            <input autoFocus placeholder="Streaming service, Conference 2025…" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="What is it for" />
          </div>
        </div>
        <div>
          <span className="label">Deliver to</span>
          <DeliveryPicker value={delivery} onChange={setDelivery} />
        </div>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex items-center gap-3">
          <span className="flex-1 text-[12px] text-ink-soft">Replies go out from the alias. Your address never shows.</span>
          <Button variant="primary" keys={["↵"]} busy={busy} onClick={() => void done()} disabled={!local || suggestion === null}>
            Create and copy
          </Button>
        </div>
      </div>
    </div>
  );
}

function deliversTo(a: Alias): string {
  const parts = [];
  if (a.toKind === "newsletter") parts.push("Feed");
  else if (a.toAddress) parts.push(a.toAddress.split("@")[0] + "@");
  for (const d of a.outside) parts.push(`${d.email.split("@")[1]?.split(".")[0] ?? d.email} ↗`);
  return parts.join(" + ") || "nowhere";
}

function AliasDetail({ a, onDelete, onViewMail }: { a: Alias; onDelete: () => void; onViewMail: () => void }) {
  const { token, attempt, say } = useMail();
  const update = useMutation(api.aliases.update);
  const remove = useMutation(api.aliases.remove);
  const [label, setLabel] = useState(a.label);
  const [note, setNote] = useState(a.note ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setLabel(a.label);
    setNote(a.note ?? "");
    setConfirmDelete(false);
  }, [a.id, a.label, a.note]);
  const save = (patch: Omit<Parameters<typeof update>[0], "sessionToken" | "id">) => attempt(() => update({ sessionToken: token, id: a.id, ...patch }));
  return (
    <div className="scroll">
      <div className="flex flex-col gap-4 px-6 py-5">
        <div>
          <span className="d3">{a.kind === "catchall" ? "Made by catch-all" : a.kind === "custom" ? "Custom alias" : "Random alias"} · {ago(a.createdAt)}</span>
          <h2 className="mono mt-1 mb-0 text-[16px] font-medium break-all" data-selectable>
            {a.address}
          </h2>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {(
            [
              ["received", a.received],
              ["forwarded", a.forwarded],
              ["replies out", a.replied],
              ["sent from it", a.sent],
              ["blocked", a.blocked],
              ["Resend quota", a.quota],
            ] as const
          ).map(([k, n]) => (
            <div key={k} className="card px-3 py-2">
              <div className="mono text-[16px]">{n}</div>
              <div className="d3 text-[11px]">{k}</div>
            </div>
          ))}
        </div>
        <div>
          <span className="label">What is it for</span>
          <div className="inp">
            <input value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => label !== a.label && void save({ label })} aria-label="Label" />
          </div>
        </div>
        <div>
          <span className="label">Note</span>
          <textarea className="plain" style={{ minHeight: 60 }} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (a.note ?? "") && void save({ note })} />
        </div>
        <div>
          <span className="label">Deliver to</span>
          <DeliveryPicker
            keys={false}
            value={{ toAddressId: (a.toAddressId as Id<"addresses"> | null) ?? null, toKind: a.toKind === "newsletter" ? "newsletter" : null, forwardTo: a.outside.map((d) => d.id) }}
            onChange={(d) => void save({ toAddressId: d.toAddressId, toKind: d.toKind, forwardTo: d.forwardTo })}
          />
        </div>
        {a.trusted.length > 0 && (
          <div className="text-[12px] text-ink-soft">
            Expected senders: <span className="mono">{a.trusted.join(", ")}</span>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          <Button className="s" keys={["↵"]} onClick={onViewMail}>
            View mail
          </Button>
          <Button className="s" keys={["X"]} onClick={() => void save({ on: !a.on }).then(() => say(a.on ? `Turned off ${a.local}. Its mail is blocked until you turn it on` : `Turned on ${a.local}`))}>
            {a.on ? "Turn off" : "Turn on"}
          </Button>
          <Button className="s" keys={["Y"]} onClick={() => (window.echo.copy(a.address), say(`${a.address} copied`))}>
            Copy
          </Button>
          <span className="flex-1" />
          {confirmDelete ? (
            <>
              <span className="self-center text-[12px] text-ink-soft">Delete for good? It can never receive mail again.</span>
              <Button
                className="s"
                onClick={() =>
                  void attempt(async () => {
                    await remove({ sessionToken: token, id: a.id });
                    say(`${a.address} deleted. Mail already received stays`);
                    onDelete();
                  })
                }
              >
                Delete
              </Button>
              <Button className="s ghost" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </>
          ) : (
            <Button className="s ghost" onClick={() => setConfirmDelete(true)}>
              Delete…
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function AliasesScreen({ onNew, onSearch }: { onNew: () => void; onSearch: (q: string) => void }) {
  const { token, attempt, say } = useMail();
  const data = useQuery(api.aliases.list, { sessionToken: token });
  const update = useMutation(api.aliases.update);
  const trust = useMutation(api.aliases.trustLeak);
  const blockLeak = useMutation(api.aliases.blockLeak);
  const [cursor, setCursor] = useState(0);
  const [q, setQ] = useState("");
  const aliases = useMemo(
    () => (data?.aliases ?? []).filter((a) => !q || `${a.address} ${a.label} ${a.note ?? ""}`.toLowerCase().includes(q.toLowerCase())),
    [data, q],
  );
  const cur = aliases[Math.min(cursor, Math.max(0, aliases.length - 1))];
  const leaky = (data?.aliases ?? []).find((a) => a.leak && a.on);

  const toggle = (a: Alias | undefined) =>
    a && void attempt(() => update({ sessionToken: token, id: a.id, on: !a.on })).then(() => say(a.on ? `Turned off ${a.local}` : `Turned on ${a.local}`));
  useKeys({
    j: () => setCursor((c) => Math.min(aliases.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowDown: () => setCursor((c) => Math.min(aliases.length - 1, c + 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    x: () => toggle(cur),
    y: () => cur && (window.echo.copy(cur.address), say(`${cur.address} copied`)),
    d: () => document.querySelector<HTMLElement>("[data-delivery] button")?.focus(),
    n: onNew,
    Enter: () => cur && onSearch(`alias:${cur.address} in:all`),
  });

  if (!data) return <div className="pane" aria-busy />;
  return (
    <div className="panes">
      <div className="pane">
        <div className="ph">
          <span className="pt">{data.domain?.name ?? "Aliases"}</span>
          <span className="mono d3">
            {plural(data.on, "alias", "aliases")}
            {data.off ? ` · ${data.off} off` : ""} · {data.blocked} blocked
          </span>
          <span className="flex-1" />
          <span className="inp !h-7 w-[140px] sm:w-[180px]">
            <input placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter aliases" />
          </span>
          <Button className="s" variant="primary" keys={["Ctrl", "Shift", "A"]} onClick={onNew}>
            New alias
          </Button>
        </div>
        {leaky?.leak && (
          <div className="mx-4 mt-3 flex flex-wrap items-center gap-2.5 rounded-[10px] border border-edge bg-raised px-3.5 py-2.5">
            <span className="h-2 w-2 rotate-45 bg-ink" aria-hidden />
            <span className="min-w-[200px] flex-1 text-[12.5px]">
              <b className="mono font-semibold">{leaky.local}</b> was made for {leaky.label} · {plural(leaky.leak.messages, "message")} from{" "}
              {plural(leaky.leak.domains.length, "unrelated sender", "unrelated senders")} ({leaky.leak.domains.slice(0, 3).join(", ")}). It may have leaked.
            </span>
            <Button className="s" onClick={() => void attempt(() => update({ sessionToken: token, id: leaky.id, on: false })).then(() => say(`Turned off ${leaky.local}`))}>
              Turn off
            </Button>
            <Button className="s ghost" onClick={() => void attempt(() => blockLeak({ sessionToken: token, id: leaky.id })).then(() => say(`Blocked ${plural(leaky.leak?.senders.length ?? 0, "sender")}`))}>
              {leaky.leak.senders.length === 1 ? "Block sender" : "Block senders"}
            </Button>
            <Button className="s ghost" onClick={() => void attempt(() => trust({ sessionToken: token, id: leaky.id }))}>
              It's fine
            </Button>
          </div>
        )}
        {!data.domain && <div className="note m-4">Add and verify a domain first. A subdomain like relay.yourdomain.com keeps aliases apart from your real addresses.</div>}
        <div className="scroll">
          <table className="tbl tbl-aliases">
            <colgroup>
              <col style={{ width: "30%" }} />
              <col />
              <col style={{ width: 130 }} />
              <col style={{ width: 80 }} />
              <col style={{ width: 90 }} />
              <col style={{ width: 54 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Alias</th>
                <th>For</th>
                <th>Delivers to</th>
                <th className="rt">Received</th>
                <th>Last</th>
                <th>On</th>
              </tr>
            </thead>
            <tbody>
              {aliases.map((a, i) => (
                <tr key={a.id} onClick={() => setCursor(i)} style={{ background: a.id === cur?.id ? "var(--lift)" : undefined, opacity: a.on ? 1 : 0.55, cursor: "default" }}>
                  <td className="mono">
                    {a.leak && a.on && <span className="mr-1.5 inline-block h-1.5 w-1.5 rotate-45 bg-ink align-middle" title="Unrelated senders" />}
                    {a.local}
                    <span className="d3">@</span>
                  </td>
                  <td>{a.label}</td>
                  <td className="mono d2">{deliversTo(a)}</td>
                  <td className="mono rt">{a.received}</td>
                  <td className="mono d3">{a.lastAt ? shortTime(a.lastAt) : "–"}</td>
                  <td>
                    <button className={`sw ${a.on ? "on" : ""}`} role="switch" aria-checked={a.on} aria-label={`${a.on ? "Turn off" : "Turn on"} ${a.address}`} onClick={(e) => (e.stopPropagation(), toggle(a))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!aliases.length && data.domain && (
            <div className="empty">
              <div className="flex max-w-[380px] flex-col items-center gap-3">
                {!q && <StageGlyph shape="ring" />}
                {!q && <h2 className="m-0 mt-2 text-[22px] leading-[28px] font-semibold tracking-[-0.03em]">No aliases yet</h2>}
                <span className="text-[13px] leading-[20px] text-ink-soft">{q ? "No alias matches." : "Make one per service, and turn it off the day it starts getting spam."}</span>
                {!q && (
                  <Button onClick={onNew} keys={["Ctrl", "Shift", "A"]}>
                    New alias
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="pane detail" data-delivery>
        {cur ? <AliasDetail key={cur.id} a={cur} onDelete={() => setCursor(0)} onViewMail={() => onSearch(`alias:${cur.address} in:all`)} /> : <NothingOpen text={aliases.length ? "Pick an alias" : "Aliases you make show up here"} />}
      </div>
    </div>
  );
}
