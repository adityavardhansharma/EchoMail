// Everyone you've written with: who they are, how often you talk, and what they last sent.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { initials, longTime, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { useMail } from "../lib/mail";

export type ContactRow = { address: string; name: string | null; nameSource: "you" | "self" | "others" | null; sent: number; received: number; lastAt: number };

function ContactListRow({ c, on, onClick }: { c: ContactRow; on: boolean; onClick: () => void }) {
  return (
    <button id={`c-${c.address}`} role="option" aria-selected={on} className={`r contact ${on ? "sel" : ""}`} onClick={onClick}>
      <span className="av">{initials({ name: c.name ?? undefined, address: c.address })}</span>
      <div className="a">
        <span className={`f ${c.name ? "" : "mono"}`}>{c.name ?? c.address}</span>
        <span className="mono d3 t">{shortTime(c.lastAt)}</span>
      </div>
      <div className="b">
        <span>{c.name ? c.address : `${c.sent} sent · ${c.received} received`}</span>
      </div>
    </button>
  );
}

const SOURCE: Record<string, string> = {
  you: "Name set by you",
  self: "The name their mail is sent with",
  others: "Name from a To or Cc line",
};

/** Click the name (or press N) to name them yourself; clearing it goes back to the name their mail carries. */
function NameEditor({ address, name, onDone }: { address: string; name: string | null; onDone: () => void }) {
  const { token, say, attempt } = useMail();
  const rename = useMutation(api.people.rename);
  const [v, setV] = useState(name ?? "");
  const save = () =>
    void attempt(async () => {
      await rename({ sessionToken: token, address, name: v });
      say(v.trim() ? `Saved the name ${v.trim()}` : "Name cleared. It fills in from their next message");
      onDone();
    });
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="inp flex-1">
        <input
          autoFocus
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), e.stopPropagation(), onDone())}
          placeholder="Their name"
          aria-label="Contact name"
        />
      </div>
      <button type="submit" className="btn s primary">
        Save
      </button>
      <button type="button" className="btn s ghost" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}

function ContactDetail({ address, renameKey }: { address: string; renameKey: number }) {
  const { token } = useMail();
  const c = useQuery(api.people.contact, { sessionToken: token, address });
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (renameKey > 0) setEditing(true);
  }, [renameKey]);
  if (c === undefined) return <div className="pane" aria-busy />;
  if (c === null) return <div className="pane empty d3">This contact is gone.</div>;
  return (
    <div className="pane">
      <div className="scroll">
        <div className="contact-page">
          <div className="flex items-center gap-4">
            <span className="av lg">{initials({ name: c.name ?? undefined, address: c.address })}</span>
            <div className="min-w-0 flex-1">
              {editing ? (
                <NameEditor address={c.address} name={c.name} onDone={() => setEditing(false)} />
              ) : (
              <h1 role="button" tabIndex={0} title="Rename (N)" onClick={() => setEditing(true)} onKeyDown={(e) => e.key === "Enter" && setEditing(true)} className={`m-0 truncate text-[26px] leading-[32px] font-semibold tracking-[-0.03em] ${c.name ? "" : "mono text-[20px]"}`} data-selectable>
                {c.name ?? c.address}
              </h1>
              )}
              {c.name && (
                <div className="mono d2 mt-0.5 truncate" data-selectable>
                  {c.address}
                </div>
              )}
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2 text-[12px] text-ink-faint">
            <span>{c.name ? SOURCE[c.nameSource ?? "others"] : "No name yet. It fills in when they write to you."}</span>
            {!editing && (
              <button className="btn s ghost" onClick={() => setEditing(true)}>
                {c.name ? "Rename" : "Add a name"}
                <span className="k">N</span>
              </button>
            )}
          </div>

          <div className="contact-stats">
            <div>
              <b>{c.received}</b>
              <span>from them</span>
            </div>
            <div>
              <b>{c.sent}</b>
              <span>from you</span>
            </div>
            <div>
              <b>{shortTime(c.lastAt)}</b>
              <span>last mail</span>
            </div>
            <div>
              <b>{shortTime(c.since)}</b>
              <span>first mail</span>
            </div>
          </div>

          <section className="mt-7">
            <div className="sec-head">
              <span>Latest from them</span>
            </div>
            {c.recent.length ? (
              c.recent.map((m) => (
                <div key={m.id} className="contact-mail">
                  <span className="truncate font-medium">{m.subject || "(no subject)"}</span>
                  <span className="d3 truncate">{m.snippet}</span>
                  <span className="mono d3 flex-none" title={longTime(m.date)}>
                    {shortTime(m.date)}
                  </span>
                </div>
              ))
            ) : (
              <div className="d3 py-2 text-[12.5px]">{c.sent ? `Nothing from them yet; you've written ${plural(c.sent, "time")}.` : "Nothing from them yet."}</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export function ContactsScreen() {
  const { token } = useMail();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [sort, setSort] = useState<"recent" | "most" | "name">("recent");
  const [renameKey, setRenameKey] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 150);
    return () => clearTimeout(t);
  }, [q]);
  const data = useQuery(api.people.contacts, { sessionToken: token, q: debounced || undefined, sort });
  const rows = data?.rows ?? [];
  const cur = rows.find((r) => r.address === current) ?? rows[0];
  useKeys({ n: () => cur && setRenameKey((k) => k + 1) });

  return (
    <div className="panes">
      <div className="pane list">
        <div className="ph">
          <span className="pt">Contacts</span>
          {data && <span className="mono d3">{data.total}</span>}
          <span className="flex-1" />
          <div className="seg" role="tablist" aria-label="Sort contacts">
            {(
              [
                ["recent", "Recent"],
                ["most", "Most"],
                ["name", "A–Z"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={sort === k} onClick={() => setSort(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="contact-search">
          <span className="mono d3">/</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by name or address" aria-label="Find a contact" spellCheck={false} />
        </div>
        <div className="scroll pb-3" role="listbox" aria-label="Contacts">
          {rows.map((c) => (
            <ContactListRow key={c.address} c={c} on={c.address === cur?.address} onClick={() => setCurrent(c.address)} />
          ))}
        </div>
      </div>
      {cur ? <ContactDetail key={cur.address} address={cur.address} renameKey={renameKey} /> : <div className="pane" />}
    </div>
  );
}
