import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, shortTime } from "../lib/format";
import { KEEP_DAYS, KEEP_THREADS, useOffline, useOfflineStatus } from "../lib/offline";
import { useKeys } from "../lib/keys";
import { errorText, useMail, type Kind } from "../lib/mail";
import { useSession } from "../lib/session";
import { Button, ErrorNote, Field, Kbd } from "../ui/kit";
import { KINDS } from "./Pickers";
import { VIEW_LABEL, type ViewMode } from "./Views";
import { DataSection, TwoFactor } from "./Data";
import { TeamSettings } from "./Team";
import { UsageSection } from "./Usage";
import { AgentsSection } from "./Agents";
import type { AppPrefsWire } from "../../../shared/ipc";

const SECTIONS = ["Views and features", "Writing", "Rules", "Senders and privacy", "Team", "Broadcasts", "Agents", "Usage and limits", "Account", "Data"] as const;
type SectionName = (typeof SECTIONS)[number];

const VIEW_NOTES: Record<ViewMode, string> = {
  classic: "One list with a reading pane.",
  tabs: "Primary, Updates, Newsletters and Receipts, each with its count.",
  streams: "Inbox for people, a readable Feed for newsletters, Records for the rest.",
  split: "Important and Other across the top, plus your own splits from searches.",
  sections: "One list grouped into Pinned, People, Notifications and Newsletters.",
};

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} className={`sw ${on ? "on" : ""}`} onClick={() => onChange(!on)} />;
}

function Row({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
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

/** Per device: recent mail kept on this computer for reading without a connection. Off by default. */
function OfflineRow() {
  const o = { ...useOffline(), ...useOfflineStatus() };
  const { say } = useMail();
  return (
    <Row
      title="Offline reading"
      note={`Keeps your newest ${KEEP_THREADS} threads from the last ${KEEP_DAYS} days on this computer, encrypted with your system keychain, so you can read them without a connection. Only this computer. Turning it off deletes them.`}
    >
      <div className="flex flex-col items-end gap-1.5">
        <Toggle on={o.reading} onChange={(v) => void o.setReading(v).then(() => say(v ? "Offline reading on. Recent mail is kept as you go" : "Offline reading off. Kept mail deleted from this computer"))} />
        {o.reading && (
          <span className="mono d3 flex items-center gap-2 whitespace-nowrap">
            {o.kept ? `${o.kept} threads · ${o.savedAt ? `saved ${shortTime(o.savedAt)}` : "saving…"}` : "nothing kept yet"}
            {o.kept > 0 && (
              <button className="btn s ghost" onClick={() => void o.clear().then(() => say("Deleted the mail kept on this computer"))}>
                Clear
              </button>
            )}
          </span>
        )}
      </div>
    </Row>
  );
}

/** Per device: staying open when the window closes (instant reopening), and opening at login. */
function BackgroundRows() {
  const { say } = useMail();
  const [p, setP] = useState<AppPrefsWire | null>(null);
  useEffect(() => {
    let live = true;
    void window.echo.appPrefs.get().then((v) => live && setP(v));
    return () => {
      live = false;
    };
  }, []);
  if (!p || p.platform === "browser") return null;
  const where = p.platform === "darwin" ? "in the menu bar and Dock" : p.platform === "win32" ? "in the notification area" : "in the tray";
  const set = (patch: Partial<Pick<AppPrefsWire, "keepRunning" | "openAtLogin">>, msg: string) =>
    void window.echo.appPrefs.set(patch).then((ok) => {
      if (ok) setP({ ...p, ...patch });
      say(ok ? msg : "Couldn't change that on this computer");
    });
  return (
    <>
      <Row
        title="Keep running when closed"
        note={
          p.tray || p.platform === "darwin"
            ? `Closing the window keeps EchoMail ${where}, so it opens instantly and new mail still notifies you. Quit with ${p.platform === "darwin" ? "⌘Q" : "Ctrl+Q"} or from the ${p.platform === "darwin" ? "menu bar" : "tray"}.`
            : "This desktop has no tray, so closing the window quits EchoMail. Add a tray (for example the AppIndicator extension on GNOME) to keep it running."
        }
      >
        <Toggle on={p.keepRunning} onChange={(v) => set({ keepRunning: v }, v ? "EchoMail keeps running when you close it" : "Closing the window now quits EchoMail")} />
      </Row>
      <Row title="Open at login" note="Starts EchoMail in the background when you log in, so it's ready the first time you open it.">
        <Toggle on={p.openAtLogin} onChange={(v) => set({ openAtLogin: v }, v ? "EchoMail opens at login" : "EchoMail no longer opens at login")} />
      </Row>
    </>
  );
}

function Views() {
  const { token, attempt, setCoach } = useMail();
  const s = useQuery(api.settings.get, { sessionToken: token });
  const update = useMutation(api.settings.update);
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const updateAddress = useMutation(api.domains.updateAddress);
  if (!s) return null;
  const set = (patch: Omit<Parameters<typeof update>[0], "sessionToken">) => attempt(() => update({ sessionToken: token, ...patch }));
  return (
    <>
      <h2 className="m-0 mb-2 text-[13px] font-semibold">Inbox view</h2>
      <div className="mb-6 grid grid-cols-1 gap-2 md:grid-cols-2">
        {(Object.keys(VIEW_LABEL) as ViewMode[]).map((v, i) => (
          <button key={v} className={`card flex items-start gap-3 px-3.5 py-3 text-left ${s.viewMode === v ? "kx" : ""}`} style={s.viewMode === v ? { borderColor: "var(--ink-faint)" } : undefined} onClick={() => void set({ viewMode: v })}>
            <span className="k">{i + 1}</span>
            <span className="flex flex-col gap-0.5">
              <b className="font-semibold">{VIEW_LABEL[v]}</b>
              <span className="text-[12px] text-ink-soft">{VIEW_NOTES[v]}</span>
            </span>
          </button>
        ))}
      </div>
      {addresses.length > 1 && (
        <>
          <h2 className="m-0 mb-1 text-[13px] font-semibold">Per inbox</h2>
          <div className="mb-6">
            {addresses.map((a) => (
              <Row key={a.id} title={a.address} note="View and Screener for this inbox">
                <div className="seg">
                  {(["default", ...Object.keys(VIEW_LABEL)] as const).map((v) => (
                    <button key={v} aria-selected={(a.viewMode ?? "default") === v} onClick={() => void attempt(() => updateAddress({ sessionToken: token, addressId: a.id, viewMode: v === "default" ? null : (v as ViewMode) }))}>
                      {v === "default" ? "Default" : VIEW_LABEL[v as ViewMode]}
                    </button>
                  ))}
                </div>
                <div className="seg">
                  {([null, true, false] as const).map((v) => (
                    <button key={String(v)} aria-selected={a.screener === v} onClick={() => void attempt(() => updateAddress({ sessionToken: token, addressId: a.id, screener: v }))}>
                      {v === null ? "Screener: default" : v ? "On" : "Off"}
                    </button>
                  ))}
                </div>
              </Row>
            ))}
          </div>
        </>
      )}
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Optional features</h2>
      <Row title="Screener" note="First-time senders wait for a yes before reaching your inbox. People you write to first skip it.">
        <Toggle on={s.screener} onChange={(v) => void set({ screener: v })} />
      </Row>
      <Row title="Bundles" note="Two or more threads from the same newsletter or service share one inbox row. Clear them together with E; Enter opens the bundle. People are never bundled.">
        <Toggle on={s.bundles !== false} onChange={(v) => void set({ bundles: v })} />
      </Row>
      <OfflineRow />
      <BackgroundRows />
      <Row title="Undo send" note={s.undoSeconds ? `Messages wait ${s.undoSeconds} seconds before leaving, so Z can take them back.` : "Off: messages leave right away."}>
        <div className="seg">
          {[0, 5, 10, 20, 30].map((n) => (
            <button key={n} aria-selected={s.undoSeconds === n} onClick={() => void set({ undoSeconds: n })}>
              {n ? `${n}s` : "Off"}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Follow-up reminders" note="New messages bring their thread back if nobody replies. You can still turn it on per message.">
        <div className="seg">
          {[0, 2, 3, 7].map((n) => (
            <button key={n} aria-selected={s.followUpDays === n} onClick={() => void set({ followUpDays: n })}>
              {n ? `${n} days` : "Off"}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Shortcut coach" note="When you use the mouse, the echo line mentions the key for next time.">
        <Toggle on={s.coach} onChange={(v) => (setCoach(v), void set({ coach: v }))} />
      </Row>
      <Row title="Keyboard lessons" note="The six-key tutorial on a sample inbox. Your mail is untouched.">
        <Button className="s" onClick={() => void set({ onboarded: false })}>
          Start again
        </Button>
      </Row>
    </>
  );
}

function Writing() {
  const { token, attempt, say } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const templates = useQuery(api.templates.list, { sessionToken: token }) ?? [];
  const updateAddress = useMutation(api.domains.updateAddress);
  const saveT = useMutation(api.templates.save);
  const removeT = useMutation(api.templates.remove);
  const [sigs, setSigs] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<{ id?: Id<"templates">; kind: "template" | "snippet"; name: string; subject: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Signatures</h2>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">Added to new messages and replies from each address, above the quoted text.</p>
      {addresses.map((a) => (
        <div key={a.id} className="mb-4 flex flex-col gap-2">
          <span className="mono d2">{a.address}</span>
          <textarea className="plain" value={sigs[a.id] ?? a.signature ?? ""} placeholder="Alex Morgan · Halcyon" onChange={(e) => setSigs((x) => ({ ...x, [a.id]: e.target.value }))} />
          {sigs[a.id] !== undefined && sigs[a.id] !== (a.signature ?? "") && (
            <div>
              <Button className="s" variant="primary" onClick={() => void attempt(async () => (await updateAddress({ sessionToken: token, addressId: a.id, signature: sigs[a.id] }), say("Signature saved")))}>
                Save signature
              </Button>
            </div>
          )}
        </div>
      ))}
      {!addresses.length && <p className="d3">Create an address under Domains first.</p>}
      <h2 className="m-0 mt-6 mb-1 text-[13px] font-semibold">Templates and snippets</h2>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">
        Insert with <Kbd keys={["Ctrl", ";"]} /> while writing. Variables: <span className="mono">{"{{firstName}} {{name}} {{email}} {{myName}} {{date}}"}</span>
      </p>
      {templates.map((t) => (
        <Row key={t.id} title={t.name} note={`${t.kind} · ${t.body.slice(0, 90)}`}>
          <Button className="s ghost" onClick={() => setEdit({ id: t.id, kind: t.kind, name: t.name, subject: t.subject ?? "", body: t.body })}>
            Edit
          </Button>
          <Button className="s ghost" onClick={() => void attempt(() => removeT({ sessionToken: token, id: t.id }))}>
            Delete
          </Button>
        </Row>
      ))}
      {edit ? (
        <form
          className="card mt-3 flex flex-col gap-3 p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await saveT({ sessionToken: token, id: edit.id, kind: edit.kind, name: edit.name, subject: edit.subject || undefined, body: edit.body });
              setEdit(null);
              setError(null);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          <div className="seg w-fit">
            {(["template", "snippet"] as const).map((k) => (
              <button type="button" key={k} aria-selected={edit.kind === k} onClick={() => setEdit({ ...edit, kind: k })}>
                {k === "template" ? "Template" : "Snippet"}
              </button>
            ))}
          </div>
          <Field label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          {edit.kind === "template" && <Field label="Subject (used when the draft has none)" value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} />}
          <textarea className="plain" style={{ minHeight: 140 }} value={edit.body} placeholder={"Hi {{firstName}},\n\n"} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
          <ErrorNote>{error}</ErrorNote>
          <div className="flex gap-2">
            <Button type="submit" variant="primary">
              Save
            </Button>
            <Button variant="ghost" onClick={() => setEdit(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button className="mt-3" onClick={() => setEdit({ kind: "snippet", name: "", subject: "", body: "" })}>
          New template or snippet
        </Button>
      )}
    </>
  );
}

type RuleDraft = { id?: Id<"rules">; name: string; enabled: boolean; from: string; to: string; subject: string; files: boolean; list: boolean; label: string; moveTo: string; markRead: boolean; star: boolean; kind: string; forwardTo: string };
export const emptyRule = (): RuleDraft => ({ name: "", enabled: true, from: "", to: "", subject: "", files: false, list: false, label: "", moveTo: "", markRead: false, star: false, kind: "", forwardTo: "" });

export function RuleEditor({ initial, onDone }: { initial: RuleDraft; onDone: () => void }) {
  const { token, say } = useMail();
  const save = useMutation(api.rules.save);
  const [r, setR] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setR(initial), [initial]);
  const set = <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => setR((x) => ({ ...x, [k]: v }));
  return (
    <form
      className="card flex flex-col gap-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await save({
            sessionToken: token,
            id: r.id,
            name: r.name,
            enabled: r.enabled,
            when: { from: r.from || undefined, to: r.to || undefined, subject: r.subject || undefined, hasAttachment: r.files || undefined, list: r.list ? "any" : undefined },
            then: {
              label: r.label || undefined,
              moveTo: (r.moveTo || undefined) as "archive" | "aside" | "later" | "trash" | "spam" | undefined,
              markRead: r.markRead || undefined,
              star: r.star || undefined,
              kind: (r.kind || undefined) as Kind | undefined,
              forwardTo: r.forwardTo || undefined,
            },
          });
          say("Rule saved. It runs on new mail as it arrives");
          onDone();
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      <Field label="Name (optional)" value={r.name} onChange={(e) => set("name", e.target.value)} />
      <span className="d3">When mail arrives that matches all of</span>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="From contains" value={r.from} onChange={(e) => set("from", e.target.value)} placeholder="orbit.ci" />
        <Field label="To contains" value={r.to} onChange={(e) => set("to", e.target.value)} placeholder="support@" />
        <Field label="Subject contains" value={r.subject} onChange={(e) => set("subject", e.target.value)} />
      </div>
      <div className="flex flex-wrap gap-5 text-[12.5px]">
        <label className="flex items-center gap-2"><Toggle on={r.files} onChange={(v) => set("files", v)} /> Has files</label>
        <label className="flex items-center gap-2"><Toggle on={r.list} onChange={(v) => set("list", v)} /> From a mailing list</label>
      </div>
      <span className="d3">Then</span>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Add label" value={r.label} onChange={(e) => set("label", e.target.value)} />
        <Field label="Forward to" value={r.forwardTo} onChange={(e) => set("forwardTo", e.target.value)} placeholder="name@example.com" />
        <div>
          <span className="label">Move to</span>
          <div className="seg flex-wrap">
            {[["", "Inbox"], ["archive", "Done"], ["later", "Later"], ["aside", "Aside"], ["trash", "Trash"]].map(([v, l]) => (
              <button type="button" key={v} aria-selected={r.moveTo === v} onClick={() => set("moveTo", v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-5 text-[12.5px]">
        <label className="flex items-center gap-2"><Toggle on={r.markRead} onChange={(v) => set("markRead", v)} /> Mark read</label>
        <label className="flex items-center gap-2"><Toggle on={r.star} onChange={(v) => set("star", v)} /> Pin</label>
        <div className="seg">
          <button type="button" aria-selected={!r.kind} onClick={() => set("kind", "")}>
            Keep category
          </button>
          {KINDS.map((k) => (
            <button type="button" key={k.kind} aria-selected={r.kind === k.kind} onClick={() => set("kind", k.kind)}>
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          Save rule
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Rules({ prefill }: { prefill: RuleDraft | null }) {
  const { token, attempt } = useMail();
  const rules = useQuery(api.rules.list, { sessionToken: token }) ?? [];
  const save = useMutation(api.rules.save);
  const remove = useMutation(api.rules.remove);
  const [edit, setEdit] = useState<RuleDraft | null>(prefill);
  useEffect(() => setEdit(prefill), [prefill]);
  return (
    <>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">Rules run on new mail as it arrives, top to bottom.</p>
      {rules.map((r) => (
        <Row key={r.id} title={r.name} note={`${r.summary} · ${r.hits} matched`}>
          <Toggle on={r.enabled} onChange={(v) => void attempt(() => save({ sessionToken: token, id: r.id, name: r.name, enabled: v, when: r.when, then: r.then }))} />
          <Button
            className="s ghost"
            onClick={() =>
              setEdit({
                id: r.id,
                name: r.name,
                enabled: r.enabled,
                from: r.when.from ?? "",
                to: r.when.to ?? "",
                subject: r.when.subject ?? "",
                files: !!r.when.hasAttachment,
                list: !!r.when.list,
                label: r.then.label ?? "",
                moveTo: r.then.moveTo ?? "",
                markRead: !!r.then.markRead,
                star: !!r.then.star,
                kind: r.then.kind ?? "",
                forwardTo: r.then.forwardTo ?? "",
              })
            }
          >
            Edit
          </Button>
          <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, id: r.id }))}>
            Delete
          </Button>
        </Row>
      ))}
      <div className="mt-3">{edit ? <RuleEditor initial={edit} onDone={() => setEdit(null)} /> : <Button onClick={() => setEdit(emptyRule())}>New rule</Button>}</div>
    </>
  );
}

/** Mailboxes outside EchoMail that aliases may forward to. Each confirms by link first. */
function OutsideMailboxes() {
  const { token, attempt, say } = useMail();
  const list = useQuery(api.aliases.destinations, { sessionToken: token }) ?? [];
  const add = useMutation(api.aliases.addDestination);
  const remove = useMutation(api.aliases.removeDestination);
  const [email, setEmail] = useState("");
  return (
    <section className="mb-6">
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Outside mailboxes</h2>
      <p className="m-0 mb-2 text-[12px] text-ink-soft">Aliases can forward here. Replies go back out from the alias through a reverse alias, so this address never shows.</p>
      {list.map((d) => (
        <Row key={d.id} title={d.email} note={d.verified ? "confirmed" : d.sentAt ? `waiting for the link sent ${ago(d.sentAt)}` : "sending a link…"}>
          {!d.verified && (
            <Button className="s ghost" onClick={() => void attempt(async () => (await add({ sessionToken: token, email: d.email }), say(`Sent another link to ${d.email}`)))}>
              Send again
            </Button>
          )}
          <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, id: d.id }))}>
            Remove
          </Button>
        </Row>
      ))}
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void attempt(async () => {
            await add({ sessionToken: token, email });
            say(`Sent a confirmation link to ${email}`);
            setEmail("");
          });
        }}
      >
        <span className="inp flex-1">
          <input placeholder="you@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Outside mailbox" />
        </span>
        <Button type="submit" disabled={!email.includes("@")}>
          Add mailbox
        </Button>
      </form>
    </section>
  );
}

function Senders() {
  const { token, attempt } = useMail();
  const lists = useQuery(api.people.lists, { sessionToken: token }) ?? [];
  const images = useQuery(api.people.imageAllowList, { sessionToken: token }) ?? [];
  const removeEntry = useMutation(api.people.removeListEntry);
  const removeImage = useMutation(api.people.removeImageAllow);
  const group = (l: "allow" | "block") => lists.filter((x) => x.list === l);
  return (
    <>
      {(["allow", "block"] as const).map((l) => (
        <section key={l} className="mb-6">
          <h2 className="m-0 mb-1 text-[13px] font-semibold">{l === "allow" ? "Approved senders" : "Blocked senders"}</h2>
          <p className="m-0 mb-2 text-[12px] text-ink-soft">
            {l === "allow" ? "Skip the Screener and spam checks. Set by Approve, Not spam, or moving a sender to a category." : "Go straight to Spam. Set by Block and Mark as spam."}
          </p>
          {group(l).map((e) => (
            <Row key={e.id} title={e.sender} note={`${e.kind ? `${KINDS.find((k) => k.kind === e.kind)?.label} · ` : ""}since ${ago(e.at)}`}>
              <Button className="s ghost" onClick={() => void attempt(() => removeEntry({ sessionToken: token, id: e.id }))}>
                Remove
              </Button>
            </Row>
          ))}
          {!group(l).length && <span className="d3 text-[12px]">None yet.</span>}
        </section>
      ))}
      <OutsideMailboxes />
      <h2 className="m-0 mb-1 mt-6 text-[13px] font-semibold">Images always load from</h2>
      <p className="m-0 mb-2 text-[12px] text-ink-soft">Everyone else's images wait for you, and trackers are always removed.</p>
      {images.map((e) => (
        <Row key={e.id} title={e.sender}>
          <Button className="s ghost" onClick={() => void attempt(() => removeImage({ sessionToken: token, id: e.id }))}>
            Remove
          </Button>
        </Row>
      ))}
      {!images.length && <span className="d3 text-[12px]">No senders yet.</span>}
    </>
  );
}

function Account({ onReconnect }: { onReconnect: () => void }) {
  const { state, signOut } = useSession();
  const me = state.status === "signedIn" ? state.me : undefined;
  return (
    <>
      <Row title="Signed in as" note={me?.username}>
        <Button className="s ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
        <Button className="s ghost" onClick={() => void signOut(true)}>
          Sign out everywhere
        </Button>
      </Row>
      <Row title="Resend" note={me?.resend ? `${me.resend.kind === "apiKey" ? "API key" : "Connected with Resend"} · ${me.resend.status === "ok" ? "working" : "needs reconnect"}` : "Not connected"}>
        <Button className="s" onClick={onReconnect}>
          Reconnect
        </Button>
      </Row>
      <Row title="Recovery codes left" note="Each code resets your password once if you forget it, or stands in for a two-factor code.">
        <span className="mono">{me?.recoveryCodesLeft ?? "–"}</span>
      </Row>
      <TwoFactor />
    </>
  );
}

function BroadcastSettings() {
  const { token, attempt, say } = useMail();
  const s = useQuery(api.settings.get, { sessionToken: token });
  const update = useMutation(api.settings.update);
  const [postal, setPostal] = useState<string | null>(null);
  if (!s) return null;
  const value = postal ?? s.postalAddress ?? "";
  return (
    <>
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Postal address</h2>
      <p className="m-0 mb-2 text-[12px] text-ink-soft">Anti-spam laws require a physical address in the footer of every broadcast, next to the unsubscribe link. Broadcasts can't be sent without one.</p>
      <textarea className="plain" style={{ minHeight: 70 }} placeholder={"Halcyon Studio\n12 Harbour Road, Bristol BS1 5TT, UK"} value={value} onChange={(e) => setPostal(e.target.value)} />
      {postal !== null && postal !== (s.postalAddress ?? "") && (
        <div className="mt-2">
          <Button className="s" variant="primary" onClick={() => void attempt(() => update({ sessionToken: token, postalAddress: postal })).then(() => (setPostal(null), say("Postal address saved")))}>
            Save
          </Button>
        </div>
      )}
      <h2 className="m-0 mt-6 mb-1 text-[13px] font-semibold">How broadcasts are sent</h2>
      <p className="m-0 text-[12px] leading-[19px] text-ink-soft">
        Each person gets their own email through Resend (100 per request), so every recipient counts toward your Resend quota. Delivery, opens, clicks, bounces and spam reports come back through EchoMail's webhook. Opens and clicks need open and click tracking turned on for the domain in Resend.
      </p>
    </>
  );
}

export function SettingsScreen({ onReconnect, initial, rulePrefill }: { onReconnect: () => void; initial?: SectionName; rulePrefill?: Partial<RuleDraft> | null }) {
  const [section, setSection] = useState<SectionName>(initial ?? "Views and features");
  // A prefill names only what it knows (from, name); the rest starts empty.
  const prefill = useMemo(() => (rulePrefill ? { ...emptyRule(), ...rulePrefill } : null), [rulePrefill]);
  useEffect(() => initial && setSection(initial), [initial]);
  const keys: Record<string, () => void> = {};
  SECTIONS.forEach((s, i) => (keys[String(i + 1)] = () => setSection(s)));
  useKeys(keys);
  return (
    <div className="panes">
      <nav className="pane settings-nav p-2" aria-label="Settings sections">
        <div className="ph -mx-2 -mt-2 mb-2">
          <span className="pt">Settings</span>
        </div>
        {SECTIONS.map((s, i) => (
          <button key={s} aria-current={s === section ? "page" : undefined} onClick={() => setSection(s)}>
            <span className="flex-1">{s}</span>
            <span className="k">{i + 1}</span>
          </button>
        ))}
      </nav>
      <div className="pane">
        <div className="scroll">
          <div className="max-w-[760px] px-4 py-5 sm:px-8 sm:py-7">
            <h1 className="m-0 mb-5 text-[26px] leading-[30px] font-semibold tracking-[-0.03em]">{section}</h1>
            {section === "Views and features" && <Views />}
            {section === "Writing" && <Writing />}
            {section === "Rules" && <Rules prefill={prefill} />}
            {section === "Senders and privacy" && <Senders />}
            {section === "Team" && <TeamSettings />}
            {section === "Broadcasts" && <BroadcastSettings />}
            {section === "Agents" && <AgentsSection />}
            {section === "Usage and limits" && <UsageSection />}
            {section === "Account" && <Account onReconnect={onReconnect} />}
            {section === "Data" && <DataSection />}
          </div>
        </div>
      </div>
    </div>
  );
}

export type { RuleDraft, SectionName };
export type SettingsData = FunctionReturnType<typeof api.settings.get>;
