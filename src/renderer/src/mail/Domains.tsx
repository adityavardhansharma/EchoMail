import { useCallback, useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { useQuery } from "convex-helpers/react/cache";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago } from "../lib/format";
import { useKeys, useVisibleInterval } from "../lib/keys";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote, Field } from "../ui/kit";
import { HistoryControl, HistoryPanel, isRunning, useHistoryRuns, useJustFinished, type HistoryRun } from "./ResendHistory";

type Domain = FunctionReturnType<typeof api.domains.list>[number];
const REGIONS = [
  ["us-east-1", "North Virginia"],
  ["eu-west-1", "Ireland"],
  ["sa-east-1", "São Paulo"],
  ["ap-northeast-1", "Tokyo"],
] as const;

function Status({ s }: { s: string }) {
  const cls = s === "verified" ? "ok" : s === "pending" || s === "partially_verified" ? "wait" : s === "not_started" ? "none" : "bad";
  const label = s.replace(/_/g, " ");
  return <span className={`st ${cls}`} aria-label={label} title={label} />;
}

function describe(d: Domain): string {
  if (d.status === "verified") return `${d.addresses.length} address${d.addresses.length === 1 ? "" : "es"} · verified`;
  if (d.status === "failed") return "records not found · check DNS";
  return `${d.progress.done} of ${d.progress.total} records`;
}

function AddDomain({ onDone, onCancel }: { onDone: (id: Id<"domains">) => void; onCancel: () => void }) {
  const { token } = useMail();
  const add = useAction(api.domainActions.add);
  const [name, setName] = useState("");
  const [region, setRegion] = useState<string>("us-east-1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);

  const submit = async (force = false, value = name) => {
    setBusy(true);
    setError(null);
    const r = await add({ sessionToken: token, name: value, region, force });
    setBusy(false);
    if (r.ok) return onDone(r.domainId);
    setError(r.error);
    setSuggestion(r.suggestion ?? null);
  };

  return (
    <form
      className="flex flex-col gap-4 p-7"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <span className="d3">Add a domain</span>
      <h1 className="m-0 text-[28px] leading-[32px] font-semibold tracking-[-0.03em]">Where should mail arrive?</h1>
      <p className="m-0 max-w-[520px] text-[13px] leading-[20px] text-ink-soft">
        Use a domain or subdomain you control. Resend will give you DNS records to add at your registrar. A domain that already receives mail elsewhere should use a subdomain.
      </p>
      <div className="max-w-[420px]">
        <Field label="Domain" mono autoFocus placeholder="mail.example.com" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <span className="label">Region</span>
        <div className="seg" role="tablist" aria-label="Region">
          {REGIONS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={region === id} onClick={() => setRegion(id)} title={id}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" keys={["↵"]} busy={busy} disabled={!name.trim()}>
          Add domain
        </Button>
        {suggestion && (
          <Button onClick={() => (setName(suggestion), void submit(false, suggestion))} disabled={busy}>
            Use {suggestion}
          </Button>
        )}
        {suggestion && (
          <Button variant="ghost" onClick={() => void submit(true)} disabled={busy}>
            Add {name} anyway
          </Button>
        )}
        <Button variant="ghost" keys={["Esc"]} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function NewAddress({ d, startOpen }: { d: Domain; startOpen: boolean }) {
  const { token, say } = useMail();
  const create = useMutation(api.domains.createAddress);
  const [local, setLocal] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(startOpen);
  if (!d.unlocked)
    return <div className="note mt-3">Addresses unlock once the DNS records below verify. Add them at your registrar, then press V to check.</div>;
  if (!open)
    return (
      <button className="addr-row add" onClick={() => setOpen(true)}>
        <span className="mono d3 w-[7px] text-center">+</span>
        New address
      </button>
    );
  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await create({ sessionToken: token, domainId: d.id, localPart: local, displayName: name || undefined });
          say(`${local.trim().toLowerCase()}@${d.name} is ready. Checking Resend for its earlier mail…`);
          setLocal("");
          setName("");
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[180px] flex-1 max-w-[260px]">
          <Field label="New address" mono autoFocus={!startOpen} placeholder="me" value={local} onChange={(e) => setLocal(e.target.value)} trailing={<span className="mono d3">@{d.name}</span>} />
        </div>
        <div className="min-w-[160px] flex-1 max-w-[240px]">
          <Field label="Name on sent mail" placeholder="Alex Morgan" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" variant="primary" disabled={!local.trim()} className="mb-[4px]">
          Create inbox
        </Button>
        {!startOpen && (
          <Button variant="ghost" className="mb-[4px]" onClick={() => (setOpen(false), setLocal(""), setName(""), setError(null))}>
            Cancel
          </Button>
        )}
      </div>
      <span className="hint">Mail Resend still has for this address (it keeps the last 30 days) comes over too.</span>
      <ErrorNote>{error}</ErrorNote>
    </form>
  );
}

type Address = Domain["addresses"][number];

function AddressRow({ a, run }: { a: Address; run: HistoryRun | undefined }) {
  const { token, say, attempt } = useMail();
  const remove = useMutation(api.domains.removeAddress);
  const flash = useJustFinished(run);
  return (
    <div className={`addr-item ${flash ? "flash" : ""}`}>
      <div className="addr-row">
        <span className="g person x" />
        <span className="mono" title={a.address} data-selectable>
          {a.address}
        </span>
        <span className="d3 truncate">{a.displayName}</span>
        <span className="flex-1" />
        <HistoryControl addressId={a.id} address={a.address} run={run} />
        <Button
          variant="ghost"
          className="s reveal"
          onClick={() =>
            void attempt(async () => {
              await remove({ sessionToken: token, addressId: a.id });
              say(`${a.address} removed. Its mail stays in All Inboxes.`);
            })
          }
        >
          Remove
        </Button>
      </div>
      {run && isRunning(run) && <HistoryPanel run={run} />}
    </div>
  );
}

/** Alias subdomain and catch-all (Phase 3). */
function DomainOptions({ d }: { d: Domain }) {
  const { token, attempt, say } = useMail();
  const set = useMutation(api.aliases.setDomainOptions);
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const sw = (on: boolean, onChange: () => void, label: string) => (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`sw ${on ? "on" : ""}`} onClick={onChange} />
  );
  return (
    <div className="mt-8 flex flex-col">
      <div className="d3 mb-1">Aliases</div>
      <div className="row-setting">
        <div className="flex flex-1 flex-col gap-0.5">
          <span className="font-medium">Use for aliases</span>
          <span className="text-[12px] text-ink-soft">New aliases go here. A subdomain like relay.{d.name.split(".").slice(-2).join(".")} keeps them apart from real addresses.</span>
        </div>
        {sw(d.forAliases, () => void attempt(() => set({ sessionToken: token, domainId: d.id, forAliases: !d.forAliases })), "Use for aliases")}
      </div>
      <div className="row-setting">
        <div className="flex flex-1 flex-col gap-0.5">
          <span className="font-medium">Catch-all</span>
          <span className="text-[12px] text-ink-soft">
            {d.catchAll
              ? "The first message to any new address here makes an alias for it. Turned-off and deleted aliases stay blocked."
              : "Off: mail to addresses that don't exist here is dropped (Resend still counts it)."}
          </span>
          {d.catchAll && addresses.length > 1 && (
            <div className="seg mt-1.5 w-fit">
              {addresses.map((a) => (
                <button key={a.id} aria-selected={d.catchAllTo === a.id} onClick={() => void attempt(() => set({ sessionToken: token, domainId: d.id, catchAllTo: a.id }))}>
                  into {a.address.split("@")[0]}@
                </button>
              ))}
            </div>
          )}
        </div>
        {sw(d.catchAll, () => void attempt(() => set({ sessionToken: token, domainId: d.id, catchAll: !d.catchAll })).then(() => say(d.catchAll ? "Catch-all off" : `Catch-all on for ${d.name}`)), "Catch-all")}
      </div>
    </div>
  );
}

function DomainDetail({ d }: { d: Domain }) {
  const { token, say } = useMail();
  const verify = useAction(api.domainActions.verify);
  const runs = useHistoryRuns();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useVisibleInterval(() => setNow(Date.now()), 10_000);

  const check = useCallback(async () => {
    setBusy(true);
    const r = await verify({ sessionToken: token, domainId: d.id });
    setBusy(false);
    say(r.ok ? `Asked Resend to check ${d.name}. Results arrive live.` : r.error);
  }, [d.id, d.name, say, token, verify]);

  const copy = useCallback(
    (i: number) => {
      const r = d.records[i];
      if (!r) return;
      window.echo.copy(r.value);
      say(`Copied the ${r.type} value for ${r.name}`);
    },
    [d.records, say],
  );

  const keys: Record<string, () => void> = { v: () => void check() };
  d.records.slice(0, 9).forEach((_, i) => (keys[String(i + 1)] = () => copy(i)));
  useKeys(keys);

  const verified = d.status === "verified";
  // Records matter while setting up; once verified they fold away (and open again if anything breaks).
  const [dnsOpen, setDnsOpen] = useState(!verified);
  useEffect(() => setDnsOpen(!verified), [verified, d.id]);
  const can = [d.canReceive && "receiving", d.canSend && "sending"].filter(Boolean).join(" and ");
  const summary = verified
    ? can
      ? `Verified · ${can}`
      : "Verified"
    : d.status === "failed"
      ? "Records not found"
      : `${d.progress.done} of ${d.progress.total} records verified`;

  const dns = (
    <section className={verified ? "mt-8" : "mt-7"}>
      <button className="sec-head fold" aria-expanded={dnsOpen} onClick={() => setDnsOpen((o) => !o)}>
        <span className="mono w-3">{dnsOpen ? "▾" : "▸"}</span>
        <span>DNS records</span>
        <span className="mono d3">
          {d.progress.done}/{d.progress.total} verified
        </span>
      </button>
      {dnsOpen && (
        <div className="dns">
          {d.records.map((r, i) => (
            <div key={`${r.record}-${r.name}-${r.type}-${i}`} className="dns-row">
              {r.status === "verified" ? <span className="dns-ok" aria-label="verified" title="verified" /> : <Status s={r.status} />}
              <span className="mono dns-type">{r.type}</span>
              <span className="mono dns-name" title={r.record} data-selectable>
                {r.name || "@"}
              </span>
              <span className="mono d2 dns-value" title={r.value} data-selectable>
                {r.priority != null && <span className="d3">{r.priority} </span>}
                {r.value}
              </span>
              <button className="btn s ghost dns-copy" onClick={() => copy(i)} aria-label={`Copy ${r.type} ${r.name}`}>
                Copy{i < 9 && <span className="k">{i + 1}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="scroll">
      <div className="domain-page">
        <header className="domain-head">
          <h1 className="m-0 text-[30px] leading-[34px] font-semibold tracking-[-0.03em]" data-selectable>
            {d.name}
          </h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12.5px]">
            <span className={`st ${verified ? "ok" : d.status === "failed" ? "bad" : "wait"}`} aria-hidden />
            <span className="font-medium">{summary}</span>
            <span className="mono d3">
              {d.region} · checked {ago(d.checkedAt, now)}
            </span>
            <span className="flex-1" />
            <Button className="s" keys={["V"]} busy={busy} onClick={() => void check()}>
              Check now
            </Button>
          </div>
          {!verified && (
            <p className="m-0 mt-3 max-w-[620px] text-[12.5px] leading-[19px] text-ink-soft">
              {d.status === "failed"
                ? "Resend couldn't find these records. Check names and values at your registrar (some add the domain to the name for you), then check again."
                : "Add the records below at your registrar. DNS changes can take a few minutes to an hour; EchoMail watches and updates live."}
            </p>
          )}
        </header>
        {!verified && dns}
        <section className="mt-7">
          <div className="sec-head">
            <span>Addresses</span>
            <span className="mono d3">{d.addresses.length}</span>
          </div>
          {d.addresses.map((a) => (
            <AddressRow key={a.id} a={a} run={runs.get(a.id)} />
          ))}
          <NewAddress d={d} startOpen={d.addresses.length === 0} />
        </section>
      <DomainOptions d={d} />
      {verified && dns}
      </div>
    </div>
  );
}

let lastDomainsRefresh = 0;
const DOMAINS_REFRESH_COOLDOWN_MS = 5 * 60_000;

export function Domains() {
  const { token, say } = useMail();
  const domains = useQuery(api.domains.list, { sessionToken: token });
  const refresh = useAction(api.domainActions.refresh);
  const [selected, setSelected] = useState<Id<"domains"> | null>(null);
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Pull from Resend at most once every 5 minutes when revisiting the Domains screen.
  useEffect(() => {
    if (Date.now() - lastDomainsRefresh < DOMAINS_REFRESH_COOLDOWN_MS) return;
    lastDomainsRefresh = Date.now();
    let alive = true;
    setSyncing(true);
    void refresh({ sessionToken: token }).then((r) => {
      if (!alive) return;
      setSyncing(false);
      if (!r.ok) say(r.error);
    });
    return () => {
      alive = false;
    };
  }, [refresh, say, token]);

  useEffect(() => {
    if (domains && domains.length && !domains.some((d) => d.id === selected)) setSelected(domains[0].id);
    if (domains && domains.length === 0 && !syncing) setAdding(true);
  }, [domains, selected, syncing]);

  useKeys({ n: () => setAdding(true), Escape: () => setAdding(false) }, { enabled: true });

  const current = domains?.find((d) => d.id === selected);
  return (
    <div className="panes">
      <div className="pane domains-list">
        <div className="ph">
          <span className="pt">Domains</span>
          {syncing && <span className="spinner d3" aria-label="Syncing with Resend" />}
          <span className="flex-1" />
          <Button className="s" keys={["N"]} onClick={() => setAdding(true)}>
            Add
          </Button>
        </div>
        <div className="scroll">
          {(domains ?? []).map((d) => (
            <button key={d.id} className={`dm ${d.id === selected && !adding ? "on" : ""}`} onClick={() => (setSelected(d.id), setAdding(false))}>
              <Status s={d.status} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-semibold">{d.name}</span>
                <span className="mono d3">{describe(d)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="pane">
        {adding ? (
          <AddDomain onDone={(id) => (setSelected(id), setAdding(false), say("Domain added. Copy the records into your DNS."))} onCancel={() => setAdding(false)} />
        ) : current ? (
          <DomainDetail d={current} />
        ) : (
          <div className="empty d3">{syncing ? "Reading your domains from Resend…" : "No domains yet."}</div>
        )}
      </div>
    </div>
  );
}
