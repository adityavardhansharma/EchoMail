// Everyone you've written with: who they are, how often you talk, and what they last sent.
import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { initials, shortTime } from "../lib/format";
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

export function ContactsScreen() {
  const { token } = useMail();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [sort, setSort] = useState<"recent" | "most" | "name">("recent");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 150);
    return () => clearTimeout(t);
  }, [q]);
  const data = useQuery(api.people.contacts, { sessionToken: token, q: debounced || undefined, sort });
  const rows = data?.rows ?? [];
  const cur = rows.find((r) => r.address === current) ?? rows[0];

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
      <div className="pane" />
    </div>
  );
}
