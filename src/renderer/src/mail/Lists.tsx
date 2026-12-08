// Lists: contacts with fields and tags, CSV import, statuses, per-contact activity, and signup forms.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { useQuery } from "convex-helpers/react/cache";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { contactsFromCsv } from "../../../../convex/lib/lists";
import { ago, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote, Field } from "../ui/kit";
import { EmptyStage, NothingOpen } from "./Empty";

type Status = "subscribed" | "pending" | "unsubscribed" | "bounced" | "complained";
type Contacts = NonNullable<FunctionReturnType<typeof api.lists.contacts>>;
type Contact = Contacts["contacts"][number];
const STATUS_LABEL: Record<Status, string> = { subscribed: "Subscribed", pending: "Waiting to confirm", unsubscribed: "Unsubscribed", bounced: "Bounced", complained: "Marked as spam" };

function StatusDot({ s }: { s: Status }) {
  return <span className={`st ${s === "subscribed" ? "ok" : s === "pending" ? "wait" : s === "unsubscribed" ? "none" : "bad"}`} title={STATUS_LABEL[s]} />;
}

function NewList({ onCreated, onCancel }: { onCreated: (id: Id<"lists">) => void; onCancel: () => void }) {
  const { token } = useMail();
  const create = useMutation(api.lists.create);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2 border-b border-line p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          onCreated(await create({ sessionToken: token, name }));
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      <span className="inp">
        <input autoFocus placeholder="Product updates" value={name} onChange={(e) => setName(e.target.value)} aria-label="List name" />
      </span>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex gap-2">
        <Button type="submit" className="s" variant="primary" disabled={!name.trim()}>
          Create list
        </Button>
        <Button className="s ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function AddContacts({ listId, onDone }: { listId: Id<"lists">; onDone: () => void }) {
  const { token, say } = useMail();
  const add = useMutation(api.lists.addContacts);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [csv, setCsv] = useState<{ name: string; parsed: ReturnType<typeof contactsFromCsv> } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const importCsv = async () => {
    if (!csv) return;
    setError(null);
    let added = 0;
    let updated = 0;
    try {
      for (let i = 0; i < csv.parsed.contacts.length; i += 500) {
        setProgress(i);
        const r = await add({ sessionToken: token, listId, source: "csv", contacts: csv.parsed.contacts.slice(i, i + 500), tags: tags ? tags.split(",") : undefined });
        added += r.added;
        updated += r.updated;
      }
      say(`Imported ${plural(added, "contact")}${updated ? `, updated ${updated}` : ""}. People who unsubscribed stay unsubscribed`);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="card m-3 flex flex-col gap-3 p-4">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-[200px] flex-1">
          <Field label="Email" mono autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ana@example.com" />
        </div>
        <div className="min-w-[160px] flex-1">
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="min-w-[140px] flex-1">
          <Field label="Tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="beta, vip" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="s"
          variant="primary"
          disabled={!email.includes("@")}
          onClick={async () => {
            try {
              const r = await add({ sessionToken: token, listId, source: "manual", contacts: [{ email, name: name || undefined }], tags: tags ? tags.split(",") : undefined });
              say(r.invalid ? "That isn't an email address" : r.added ? `Added ${email}` : `Updated ${email}`);
              setEmail("");
              setName("");
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          Add contact
        </Button>
        <span className="d3 text-[12px]">or</span>
        <Button className="s" onClick={() => file.current?.click()}>
          Import CSV…
        </Button>
        <input
          ref={file}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            if (f.size > 20 * 1024 * 1024) return setError("That CSV is over 20 MB. Split it into smaller files.");
            setCsv({ name: f.name, parsed: contactsFromCsv(await f.text()) });
          }}
        />
        <span className="flex-1" />
        <Button className="s ghost" onClick={onDone}>
          Close
        </Button>
      </div>
      {csv && (
        <div className="note flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1">
            <b className="font-semibold">{csv.name}</b>: {plural(csv.parsed.contacts.length, "contact")}
            {csv.parsed.skipped ? `, ${csv.parsed.skipped} rows skipped (no valid email or a repeat)` : ""}. Columns: <span className="mono">{csv.parsed.columns.join(", ")}</span>. Tags above are added to everyone.
          </span>
          <Button className="s" variant="primary" busy={progress !== null} disabled={!csv.parsed.contacts.length} onClick={() => void importCsv()}>
            {progress !== null ? `${progress}…` : `Import ${csv.parsed.contacts.length}`}
          </Button>
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
      <span className="d3 text-[11.5px]">CSV: a column named email is required; name or first/last name, and tags, are recognized. Every other column becomes a field you can use as {"{{field.column}}"}.</span>
    </div>
  );
}

function ContactDetail({ c, onGone }: { c: Contact; onGone: () => void }) {
  const { token, attempt, say } = useMail();
  const activity = useQuery(api.lists.activity, { sessionToken: token, contactId: c.id });
  const update = useMutation(api.lists.updateContact);
  const remove = useMutation(api.lists.removeContacts);
  const [name, setName] = useState(c.name ?? "");
  const [tags, setTags] = useState(c.tags.join(", "));
  useEffect(() => (setName(c.name ?? ""), setTags(c.tags.join(", "))), [c.id, c.name, c.tags]);
  return (
    <div className="scroll">
      <div className="flex flex-col gap-4 px-6 py-5">
        <div>
          <span className="d3">
            {STATUS_LABEL[c.status]} · added {ago(c.createdAt)} from {c.source === "form" ? "a signup form" : c.source === "csv" ? "a CSV" : "by hand"}
          </span>
          <h2 className="mono mt-1 mb-0 text-[16px] font-medium break-all" data-selectable>
            {c.email}
          </h2>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="card px-3 py-2">
            <div className="mono text-[16px]">{c.opens}</div>
            <div className="d3 text-[11px]">broadcasts opened</div>
          </div>
          <div className="card px-3 py-2">
            <div className="mono text-[16px]">{c.clicks}</div>
            <div className="d3 text-[11px]">clicked</div>
          </div>
        </div>
        <div>
          <span className="label">Name</span>
          <div className="inp">
            <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== (c.name ?? "") && void attempt(() => update({ sessionToken: token, contactId: c.id, name }))} aria-label="Name" />
          </div>
        </div>
        <div>
          <span className="label">Tags</span>
          <div className="inp">
            <input value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => tags !== c.tags.join(", ") && void attempt(() => update({ sessionToken: token, contactId: c.id, tags }))} aria-label="Tags" />
          </div>
        </div>
        {Object.keys(c.fields).length > 0 && (
          <div>
            <span className="label">Fields</span>
            <div className="flex flex-col gap-1 text-[12.5px]">
              {Object.entries(c.fields).map(([k, v]) => (
                <div key={k} className="flex gap-3">
                  <span className="mono d3 w-[110px] flex-none truncate">{k}</span>
                  <span className="min-w-0 flex-1 truncate" data-selectable>
                    {v}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div>
          <span className="label">Activity</span>
          {activity?.sends.length ? (
            activity.sends.map((s) => (
              <div key={s.id} className="flex items-center gap-2 border-b border-line py-2 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate">{s.subject || s.broadcast}</span>
                {s.clickedAt ? <span className="tg x">clicked</span> : s.openedAt ? <span className="tg">opened</span> : <span className="tg h">{s.status}</span>}
                <span className="mono d3">{shortTime(s.at)}</span>
              </div>
            ))
          ) : (
            <span className="d3 text-[12px]">No broadcasts sent to them yet.</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          {(c.status === "subscribed" || c.status === "unsubscribed") && (
            <Button className="s" onClick={() => void attempt(() => update({ sessionToken: token, contactId: c.id, status: c.status === "subscribed" ? "unsubscribed" : "subscribed" }))}>
              {c.status === "subscribed" ? "Unsubscribe" : "Subscribe again"}
            </Button>
          )}
          <span className="flex-1" />
          <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, contactIds: [c.id] })).then(() => (say(`Removed ${c.email}`), onGone()))}>
            Remove
          </Button>
        </div>
      </div>
    </div>
  );
}

function Forms({ listId }: { listId: Id<"lists"> }) {
  const { token, attempt, say } = useMail();
  const forms = (useQuery(api.lists.forms, { sessionToken: token }) ?? []).filter((f) => f.listId === listId);
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const site = useQuery(api.lists.siteUrl, {});
  const save = useMutation(api.lists.saveForm);
  const remove = useMutation(api.lists.removeForm);
  const [edit, setEdit] = useState<{ id?: Id<"signupForms">; name: string; doubleOptIn: boolean; fromAddressId: Id<"addresses"> | null; tags: string; successUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const snippet = (publicId: string) =>
    `<form action="${site}/forms/${publicId}" method="post">\n  <input type="email" name="email" placeholder="you@example.com" required>\n  <input type="text" name="name" placeholder="Name">\n  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px">\n  <button type="submit">Subscribe</button>\n</form>`;
  return (
    <div className="scroll">
      <div className="flex max-w-[760px] flex-col gap-4 p-5">
        <p className="m-0 text-[12px] text-ink-soft">
          A form people fill in on your website, or on the hosted page. With double opt-in they get a confirmation email first and only join once they click it. Extra fields (any input name) are saved on the contact.
        </p>
        {forms.map((f) => (
          <div key={f.id} className="card flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <b className="flex-1 font-semibold">{f.name}</b>
              <span className="tg">{f.doubleOptIn ? "double opt-in" : "single opt-in"}</span>
              <span className="mono d3">{plural(f.submissions, "signup")}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="mono d2 min-w-0 flex-1 truncate" data-selectable>
                {site}/forms/{f.publicId}
              </span>
              <Button className="s" onClick={() => (window.echo.copy(`${site}/forms/${f.publicId}`), say("Link copied"))}>
                Copy link
              </Button>
              <Button className="s" onClick={() => window.echo.openExternal(`${site}/forms/${f.publicId}`)}>
                Open
              </Button>
            </div>
            <pre className="mono m-0 overflow-x-auto rounded-[8px] border border-line bg-well p-3 text-[11px] leading-[17px] select-text">{snippet(f.publicId)}</pre>
            <div className="flex gap-2">
              <Button className="s" onClick={() => (window.echo.copy(snippet(f.publicId)), say("Snippet copied. Paste it into your website"))}>
                Copy snippet
              </Button>
              <Button className="s ghost" onClick={() => setEdit({ id: f.id, name: f.name, doubleOptIn: f.doubleOptIn, fromAddressId: f.fromAddressId, tags: f.tags.join(", "), successUrl: f.successUrl ?? "" })}>
                Edit
              </Button>
              <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, id: f.id }))}>
                Delete
              </Button>
            </div>
          </div>
        ))}
        {edit ? (
          <form
            className="card flex flex-col gap-3 p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!edit.fromAddressId) return setError("Pick an address to send confirmations from.");
              try {
                await save({ sessionToken: token, id: edit.id, listId, name: edit.name, doubleOptIn: edit.doubleOptIn, fromAddressId: edit.fromAddressId, tags: edit.tags, successUrl: edit.successUrl || undefined });
                setEdit(null);
                setError(null);
                say("Form saved");
              } catch (err) {
                setError(errorText(err));
              }
            }}
          >
            <Field label="Name (shown on the hosted page)" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
              <div className="seg">
                <button type="button" aria-selected={edit.doubleOptIn} onClick={() => setEdit({ ...edit, doubleOptIn: true })}>
                  Double opt-in
                </button>
                <button type="button" aria-selected={!edit.doubleOptIn} onClick={() => setEdit({ ...edit, doubleOptIn: false })}>
                  Single opt-in
                </button>
              </div>
              <span className="d3">{edit.doubleOptIn ? "a confirmation email goes out first" : "people join right away"}</span>
            </div>
            <div>
              <span className="label">Send confirmations from</span>
              <div className="seg flex-wrap">
                {addresses.map((a) => (
                  <button type="button" key={a.id} aria-selected={edit.fromAddressId === a.id} onClick={() => setEdit({ ...edit, fromAddressId: a.id })}>
                    <span className="mono">{a.address}</span>
                  </button>
                ))}
              </div>
            </div>
            <Field label="Tag everyone who signs up here" value={edit.tags} onChange={(e) => setEdit({ ...edit, tags: e.target.value })} placeholder="website" />
            <Field label="Thank-you page (optional)" mono value={edit.successUrl} onChange={(e) => setEdit({ ...edit, successUrl: e.target.value })} placeholder="https://example.com/thanks" />
            <ErrorNote>{error}</ErrorNote>
            <div className="flex gap-2">
              <Button type="submit" variant="primary">
                Save form
              </Button>
              <Button variant="ghost" onClick={() => setEdit(null)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button onClick={() => setEdit({ name: "Subscribe", doubleOptIn: true, fromAddressId: addresses[0]?.id ?? null, tags: "", successUrl: "" })}>New signup form</Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ListsScreen() {
  const { token, attempt, say } = useMail();
  const lists = useQuery(api.lists.all, { sessionToken: token });
  const removeList = useMutation(api.lists.remove);
  const [listId, setListId] = useState<Id<"lists"> | null>(null);
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState<"contacts" | "forms">("contacts");
  const [status, setStatus] = useState<Status | "all">("all");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const list = lists?.find((l) => l.id === listId) ?? lists?.[0];
  const data = useQuery(api.lists.contacts, list ? { sessionToken: token, listId: list.id, ...(status !== "all" ? { status } : {}), ...(q.trim() ? { q } : {}) } : "skip");
  const rows = useMemo(() => data?.contacts ?? [], [data]);
  const cur = rows[Math.min(cursor, Math.max(0, rows.length - 1))];
  useEffect(() => (setCursor(0), setConfirmDelete(false)), [list?.id, status, q]);
  useKeys({
    j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    n: () => list && (setTab("contacts"), setAdding(true)),
  });

  if (!lists) return <div className="pane" aria-busy />;
  return (
    <div className="panes">
      <div className="pane domains-list">
        <div className="ph">
          <span className="pt">Lists</span>
          <span className="flex-1" />
          <Button className="s" onClick={() => setCreating(true)}>
            New list
          </Button>
        </div>
        {creating && <NewList onCreated={(id) => (setCreating(false), setListId(id))} onCancel={() => setCreating(false)} />}
        <div className="scroll">
          {lists.map((l) => (
            <button key={l.id} className={`dm ${l.id === list?.id ? "on" : ""}`} onClick={() => setListId(l.id)}>
              <span className="g x" style={{ borderRadius: 1.5 }} aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{l.name}</span>
                <span className="mono d3">
                  {l.counts.subscribed} subscribed{l.counts.pending ? ` · ${l.counts.pending} waiting` : ""}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
      {list ? (
        <div className="pane">
          <div className="ph">
            <span className="pt">{list.name}</span>
            <div className="seg">
              <button aria-selected={tab === "contacts"} onClick={() => setTab("contacts")}>
                Contacts
              </button>
              <button aria-selected={tab === "forms"} onClick={() => setTab("forms")}>
                Signup forms
              </button>
            </div>
            <span className="flex-1" />
            {confirmDelete ? (
              <>
                <span className="text-[12px] text-ink-soft">Delete the list and its {plural(Object.values(list.counts).reduce((a, b) => a + b, 0), "contact")}?</span>
                <Button className="s" onClick={() => void attempt(() => removeList({ sessionToken: token, listId: list.id })).then(() => (say(`Deleted ${list.name}`), setListId(null)))}>
                  Delete
                </Button>
                <Button className="s ghost" onClick={() => setConfirmDelete(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button className="s ghost" onClick={() => setConfirmDelete(true)}>
                Delete list…
              </Button>
            )}
          </div>
          {tab === "forms" ? (
            <Forms listId={list.id} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <div className="seg flex-wrap">
                  {(["all", "subscribed", "pending", "unsubscribed", "bounced", "complained"] as const).map((s) => (
                    <button key={s} aria-selected={status === s} onClick={() => setStatus(s)}>
                      {s === "all" ? "All" : s === "pending" ? "Waiting" : s === "complained" ? "Spam reports" : STATUS_LABEL[s]}
                      {s !== "all" && list.counts[s] ? <span className="mono d3 ml-1">{list.counts[s]}</span> : null}
                    </button>
                  ))}
                </div>
                <span className="inp !h-7 min-w-[120px] flex-1">
                  <input placeholder="Filter by email, name or tag" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter contacts" />
                </span>
                <Button className="s" variant="primary" keys={["N"]} onClick={() => setAdding(true)}>
                  Add
                </Button>
              </div>
              {adding && <AddContacts listId={list.id} onDone={() => setAdding(false)} />}
              <div className="scroll">
                <table className="tbl">
                  <colgroup>
                    <col style={{ width: 30 }} />
                    <col style={{ width: "38%" }} />
                    <col />
                    <col style={{ width: 110 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th />
                      <th>Email</th>
                      <th>Name · tags</th>
                      <th>Added</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c, i) => (
                      <tr key={c.id} onClick={() => setCursor(i)} style={{ background: c.id === cur?.id ? "var(--lift)" : undefined, cursor: "default", opacity: c.status === "subscribed" || c.status === "pending" ? 1 : 0.6 }}>
                        <td>
                          <StatusDot s={c.status} />
                        </td>
                        <td className="mono">{c.email}</td>
                        <td>
                          {c.name ?? ""} {c.tags.map((t) => <span key={t} className="tg ml-1">{t}</span>)}
                        </td>
                        <td className="mono d3">{shortTime(c.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data && !rows.length && <div className="empty d3">{q || status !== "all" ? "No contact matches." : "No contacts yet. Press N to add some, or import a CSV."}</div>}
                {data && data.total > rows.length && <div className="p-4 d3 text-[12px]">Showing the newest {rows.length} of {data.total}. Filter to find others.</div>}
              </div>
            </>
          )}
        </div>
      ) : (
        creating ? (
          <div className="pane" />
        ) : lists.length ? (
          <NothingOpen text="Pick a list" />
        ) : (
          <EmptyStage
            shape="circle"
            title="No lists yet"
            text="A list holds the people a broadcast goes to. Add them by hand, import a CSV, or collect them with a signup form."
            action={
              <Button variant="primary" onClick={() => setCreating(true)}>
                New list
              </Button>
            }
          />
        )
      )}
      {list && tab === "contacts" && (
        <div className="pane detail">{cur ? <ContactDetail key={cur.id} c={cur} onGone={() => setCursor(0)} /> : <div className="empty d3">Pick a contact.</div>}</div>
      )}
    </div>
  );
}
