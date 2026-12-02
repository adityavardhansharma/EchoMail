// Settings › Agents: keys for AI agents that use EchoMail through its MCP server, what each may do, and what they did.
import { useEffect, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago } from "../lib/format";
import { useMail } from "../lib/mail";
import { Button, ErrorNote } from "../ui/kit";

type Scope = "read" | "organize" | "draft" | "send" | "configure" | "destroy";

const SCOPES: { scope: Scope; title: string; note: string }[] = [
  { scope: "read", title: "Read", note: "Lists, search, threads, files, contacts and settings." },
  { scope: "organize", title: "Organize", note: "Done, reply later, set aside, snooze, trash, spam, labels, categories, Screener. Undoable." },
  { scope: "draft", title: "Draft", note: "Write and edit drafts. Without Send, a person sends them from here." },
  { scope: "send", title: "Send", note: "Send mail, unsubscribe, answer invitations, forwarding rules." },
  { scope: "configure", title: "Configure", note: "Rules, aliases, sender inboxes, templates and splits." },
  { scope: "destroy", title: "Delete forever", note: "Permanently delete threads already in the trash. Can't be undone." },
];
const DEFAULT: Scope[] = ["read", "organize", "draft"];
const EXPIRY = [
  { days: 0, label: "Never" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`sw ${on ? "on" : ""}`} onClick={() => onChange(!on)} />;
}

function Row({ title, note, children }: { title: React.ReactNode; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="row-setting">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        {note && <span className="text-[12px] text-ink-soft">{note}</span>}
      </div>
      {children}
    </div>
  );
}

function ScopeEditor({ scopes, onChange }: { scopes: Scope[]; onChange: (s: Scope[]) => void }) {
  return (
    <>
      {SCOPES.map((s) => (
        <Row key={s.scope} title={s.title} note={s.note}>
          <Toggle label={s.title} on={scopes.includes(s.scope)} onChange={(v) => onChange(v ? [...scopes, s.scope] : scopes.filter((x) => x !== s.scope))} />
        </Row>
      ))}
    </>
  );
}

function NumberField({ label, value, onChange, min, max, suffix }: { label: string; value: number; onChange: (n: number) => void; min: number; max: number; suffix: string }) {
  return (
    <label className="flex items-center gap-2 text-[12px] text-ink-soft">
      <span>{label}</span>
      <span className="inp mono" style={{ width: 92, height: 32 }}>
        <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || 0)))} aria-label={label} />
      </span>
      <span>{suffix}</span>
    </label>
  );
}

/** The ready-to-paste MCP config for an agent app, with this machine's command. */
function useConfig(key: string | null) {
  const [cmd, setCmd] = useState<{ command: string; args: string[] } | null>(null);
  useEffect(() => {
    void window.echo.mcpCommand().then(setCmd);
  }, []);
  if (!key || !cmd) return "";
  return JSON.stringify({ mcpServers: { echomail: { command: cmd.command, args: cmd.args, env: { ECHOMAIL_AGENT_KEY: key } } } }, null, 2);
}

function NewKey({ onDone }: { onDone: () => void }) {
  const { token, say } = useMail();
  const create = useAction(api.agentKeys.create);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(DEFAULT);
  const [hold, setHold] = useState(5);
  const [rate, setRate] = useState(20);
  const [expiry, setExpiry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const config = useConfig(key);

  if (key) {
    return (
      <div className="card kx mb-6 p-4">
        <h2 className="m-0 mb-1 text-[13px] font-semibold">Key for {name}</h2>
        <p className="m-0 mb-3 text-[12px] text-ink-soft">Shown once. Paste the config into the agent app's MCP settings. EchoMail keeps only a fingerprint of the key.</p>
        <pre className="mono m-0 mb-3 overflow-x-auto rounded-[8px] p-3" style={{ background: "var(--well)", border: "1px solid var(--edge)", whiteSpace: "pre" }}>
          {config || key}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => (window.echo.copy(config || key), say("Copied the MCP config"))}>Copy config</Button>
          <Button className="ghost" onClick={() => (window.echo.copy(key), say("Copied the key"))}>
            Copy key only
          </Button>
          <span className="flex-1" />
          <Button variant="primary" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="card mb-6 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        void create({ sessionToken: token, name, scopes, sendHoldMinutes: hold, sendsPerHour: rate, expiresInDays: expiry || undefined })
          .then((r) => (r.ok ? setKey(r.key) : setError(r.error)))
          .finally(() => setBusy(false));
      }}
    >
      <h2 className="m-0 mb-3 text-[13px] font-semibold">New agent key</h2>
      <span className="inp mb-2">
        <input autoFocus placeholder="Which agent is this for?" value={name} onChange={(e) => setName(e.target.value)} aria-label="Key name" maxLength={60} />
      </span>
      <ScopeEditor scopes={scopes} onChange={setScopes} />
      {scopes.includes("send") && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 py-3">
          <NumberField label="Hold sends for" value={hold} onChange={setHold} min={0} max={1440} suffix="min under Scheduled" />
          <NumberField label="At most" value={rate} onChange={setRate} min={1} max={500} suffix="emails an hour" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 py-3">
        <span className="text-[12px] text-ink-soft">Expires</span>
        {EXPIRY.map((x) => (
          <button key={x.days} type="button" className={`btn s ${expiry === x.days ? "" : "ghost"}`} aria-pressed={expiry === x.days} onClick={() => setExpiry(x.days)}>
            {x.label}
          </button>
        ))}
      </div>
      <ErrorNote>{error}</ErrorNote>
      <div className="mt-2 flex gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !scopes.length}>
          Create key
        </Button>
        <Button className="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

type KeyRow = NonNullable<ReturnType<typeof useQuery<typeof api.agentKeys.list>>>[number];

function KeyItem({ k }: { k: KeyRow }) {
  const { token, attempt, say } = useMail();
  const update = useMutation(api.agentKeys.update);
  const revoke = useMutation(api.agentKeys.revoke);
  const remove = useMutation(api.agentKeys.remove);
  const [open, setOpen] = useState(false);
  const status = k.revokedAt ? `revoked ${ago(k.revokedAt)}` : !k.active ? "expired" : k.lastUsedAt ? `used ${ago(k.lastUsedAt)} · ${k.callsToday} calls today` : "not used yet";
  const scopes = k.scopes.map((s) => SCOPES.find((x) => x.scope === s)?.title ?? s).join(", ");
  return (
    <div className="mb-2">
      <Row
        title={
          <span className={k.active ? "" : "d3"}>
            {k.name} <span className="mono d3">{k.prefix}…</span>
          </span>
        }
        note={`${scopes || "no permissions"}${k.scopes.includes("send") ? ` · sends held ${k.sendHoldMinutes} min, ${k.sendsThisHour}/${k.sendsPerHour} this hour` : ""} · ${status}${k.expiresAt && k.active ? ` · expires ${new Date(k.expiresAt).toLocaleDateString()}` : ""}`}
      >
        {k.active ? (
          <>
            <Button className="s ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? "Close" : "Edit"}
            </Button>
            <Button className="s ghost" onClick={() => void attempt(async () => (await revoke({ sessionToken: token, id: k.id }), say(`Revoked ${k.name}. Its agent can't do anything now.`)))}>
              Revoke
            </Button>
          </>
        ) : (
          <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, id: k.id }))}>
            Remove
          </Button>
        )}
      </Row>
      {open && k.active && (
        <div className="card mb-3 px-4 py-1">
          <ScopeEditor scopes={k.scopes as Scope[]} onChange={(s) => void attempt(() => update({ sessionToken: token, id: k.id, scopes: s }))} />
          {k.scopes.includes("send") && (
            <div className="flex flex-wrap gap-x-6 gap-y-2 py-3">
              <NumberField label="Hold sends for" value={k.sendHoldMinutes} onChange={(n) => void attempt(() => update({ sessionToken: token, id: k.id, sendHoldMinutes: n }))} min={0} max={1440} suffix="min under Scheduled" />
              <NumberField label="At most" value={k.sendsPerHour} onChange={(n) => void attempt(() => update({ sessionToken: token, id: k.id, sendsPerHour: n }))} min={1} max={500} suffix="emails an hour" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Activity() {
  const { token, attempt, say } = useMail();
  const rows = useQuery(api.agentKeys.activity, { sessionToken: token, limit: 60 }) ?? [];
  const undo = useMutation(api.agentKeys.undo);
  const runUndo = (actionId: Id<"agentActions">, wholeRun: boolean) =>
    void attempt(async () => {
      const r = await undo({ sessionToken: token, actionId, wholeRun });
      say(r.actions ? `Undone: ${r.threads} thread${r.threads === 1 ? "" : "s"} put back` : "Nothing left to undo there");
    });
  return (
    <section className="mt-8">
      <h2 className="m-0 mb-1 text-[13px] font-semibold">What agents did</h2>
      <p className="m-0 mb-2 text-[12px] text-ink-soft">Every change an agent makes, newest first. Triage can be undone; sends and sender lists can't.</p>
      {rows.map((x) => (
        <Row
          key={x.id}
          title={<span className={x.undoneAt ? "d3" : ""}>{x.summary}</span>}
          note={
            <span className="mono">
              {x.keyName} · {x.tool} · {ago(x.at)}
              {x.undoneAt ? " · undone" : ""}
            </span>
          }
        >
          {x.undoable && (
            <>
              <Button className="s ghost" onClick={() => runUndo(x.id, false)}>
                Undo
              </Button>
              {x.runId && (
                <Button className="s ghost" title="Undo everything this agent session changed" onClick={() => runUndo(x.id, true)}>
                  Undo session
                </Button>
              )}
            </>
          )}
        </Row>
      ))}
      {!rows.length && <span className="d3 text-[12px]">Nothing yet.</span>}
    </section>
  );
}

export function AgentsSection() {
  const { token } = useMail();
  const keys = useQuery(api.agentKeys.list, { sessionToken: token });
  const [adding, setAdding] = useState(false);
  if (!keys) return null;
  const live = keys.filter((k) => k.active);
  const old = keys.filter((k) => !k.active);
  return (
    <>
      <p className="m-0 mb-5 max-w-[640px] text-[13px] text-ink-soft">
        AI agents use EchoMail through its MCP server, which runs on this computer. Each agent gets its own key, and the key decides what it may do. Mail stays untrusted to agents, big changes need a preview first, and you can undo
        what they change.
      </p>
      {adding ? (
        <NewKey onDone={() => setAdding(false)} />
      ) : (
        <div className="mb-6">
          <Button variant="primary" onClick={() => setAdding(true)}>
            New agent key
          </Button>
        </div>
      )}
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Keys</h2>
      {live.map((k) => (
        <KeyItem key={k.id} k={k} />
      ))}
      {!live.length && <span className="d3 text-[12px]">No active keys. Agents can't reach your mail.</span>}
      {old.length > 0 && (
        <>
          <h2 className="m-0 mb-1 mt-6 text-[13px] font-semibold">Revoked and expired</h2>
          {old.map((k) => (
            <KeyItem key={k.id} k={k} />
          ))}
        </>
      )}
      <Activity />
    </>
  );
}
