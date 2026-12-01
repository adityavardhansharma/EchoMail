// Sender inboxes: create from any email (B), edit the matches, and the inbox header.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { initials, plural } from "../lib/format";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote, Kbd } from "../ui/kit";

type SenderInbox = FunctionReturnType<typeof api.senderInboxes.list>[number];

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" className="flex items-center gap-2.5 border-0 bg-transparent p-0 text-left text-[12.5px]" onClick={() => onChange(!on)}>
      <span className={`sw ${on ? "on" : ""}`} />
      {label}
    </button>
  );
}

export function NewSenderInbox({ address, onClose, onCreated }: { address: string; onClose: () => void; onCreated: (id: Id<"senderInboxes">) => void }) {
  const { token, say } = useMail();
  const p = useQuery(api.senderInboxes.preview, { sessionToken: token, address });
  const create = useMutation(api.senderInboxes.create);
  const [by, setBy] = useState<"domain" | "address" | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [keep, setKeep] = useState(true);
  const [replies, setReplies] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const match = by ?? (p && !p.shared ? "domain" : "address");
  const defaultName = p ? (match === "domain" ? p.company : (p.name ?? p.address)) : "";

  const submit = async () => {
    if (!p) return;
    try {
      const id = await create({
        sessionToken: token,
        name: name ?? defaultName,
        match: [{ kind: match, value: match === "domain" ? p.domain : p.address }],
        keepInInbox: keep,
        includeReplies: replies,
      });
      say(`${name ?? defaultName} is now its own inbox under Senders`);
      onCreated(id);
    } catch (e) {
      setError(errorText(e));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement).tagName === "INPUT";
      if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
      else if (e.key === "Enter") (e.preventDefault(), void submit());
      else if (!inField && e.key === "1" && p && !p.shared) setBy("domain");
      else if (!inField && e.key === "2") setBy("address");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex flex-col gap-4" style={{ width: "min(500px, 100%)" }} role="dialog" aria-label="New inbox from sender">
        <div className="flex items-center gap-3">
          <span className="av">{initials({ name: p?.name ?? undefined, address })}</span>
          <div className="flex flex-1 flex-col">
            <b className="font-semibold">New inbox from {p?.name ?? address}</b>
            <span className="mono d3">{address}</span>
          </div>
          <span className="k">Esc</span>
        </div>
        <span className="d3">Collect mail from</span>
        <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none">
          {p && !p.shared && (
            <button aria-selected={match === "domain"} onClick={() => setBy("domain")} className="!h-auto py-2">
              <span className="k">1</span>
              <span className="flex flex-1 flex-col">
                <span>Everyone at {p.domain}</span>
                <span className="mono d3">
                  {plural(p.domainCount, "email")}
                  {p.capped ? "+" : ""} from {plural(p.people.length, "person", "people")}
                  {p.people.length ? ` · ${p.people.slice(0, 3).join(", ")}${p.people.length > 3 ? ` and ${p.people.length - 3} more` : ""}` : ""}
                </span>
              </span>
            </button>
          )}
          <button aria-selected={match === "address"} onClick={() => setBy("address")} className="!h-auto py-2">
            <span className="k">2</span>
            <span className="flex flex-1 flex-col">
              <span>Only {address}</span>
              <span className="mono d3">{p ? `${plural(p.addressCount, "email")}${p.capped ? "+" : ""}` : "…"}</span>
            </span>
          </button>
        </div>
        {p?.shared && <div className="note">{p.domain} is shared by many people, so only the full address can be matched.</div>}
        <div>
          <span className="label">Name</span>
          <div className="inp">
            <input value={name ?? defaultName} onChange={(e) => setName(e.target.value)} aria-label="Inbox name" />
          </div>
        </div>
        <div className="flex flex-col gap-2.5">
          <Toggle on={keep} onChange={setKeep} label="Also keep them in the main inbox" />
          <Toggle on={replies} onChange={setReplies} label="Include my replies so whole threads show" />
        </div>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex items-center gap-2">
          <span className="d3 flex-1 text-[12px]">Appears under Senders in the sidebar. Existing mail matches now.</span>
          <Button variant="primary" keys={["↵"]} onClick={() => void submit()} disabled={!p}>
            Create inbox
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Header of a sender inbox: name, matches (add / remove), options, delete. */
export function SenderInboxHeader({ inbox, count, onDeleted }: { inbox: SenderInbox; count: number; onDeleted: () => void }) {
  const { token, say, attempt } = useMail();
  const update = useMutation(api.senderInboxes.update);
  const remove = useMutation(api.senderInboxes.remove);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState("");
  const [name, setName] = useState(inbox.name);
  useEffect(() => setName(inbox.name), [inbox.name]);
  const save = (patch: Parameters<typeof update>[0] extends infer A ? Omit<A & object, "sessionToken" | "id"> : never) =>
    attempt(() => update({ sessionToken: token, id: inbox.id, ...patch }));
  return (
    <div className="flex flex-none flex-col gap-2 border-b border-line px-4 py-3">
      <div className="flex items-center gap-2">
        {editing ? (
          <input
            className="min-w-0 flex-1 border-0 bg-transparent text-[14px] font-semibold text-ink outline-none"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void save({ name })}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            aria-label="Inbox name"
          />
        ) : (
          <span className="pt flex-1 truncate">{inbox.name}</span>
        )}
        <span className="mono d3">{plural(count, "thread")}</span>
        <Button className="s ghost" onClick={() => setEditing((e) => !e)}>
          {editing ? "Done editing" : "Edit"}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {inbox.match.map((m) => (
          <span key={`${m.kind}:${m.value}`} className="tg">
            <span className="mono">{m.kind === "domain" ? `@${m.value}` : m.value}</span>
            {editing && inbox.match.length > 1 && (
              <button className="d3 border-0 bg-transparent p-0" aria-label={`Remove ${m.value}`} onClick={() => void save({ match: inbox.match.filter((x) => x !== m) })}>
                ×
              </button>
            )}
          </span>
        ))}
        {editing && (
          <span className="inp !h-[22px] !px-2">
            <input
              className="!text-[12px]"
              placeholder="+ add address or @domain"
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !adding.trim()) return;
                const v = adding.trim().toLowerCase();
                const m = v.startsWith("@") || !v.includes("@") ? { kind: "domain" as const, value: v.replace(/^@/, "") } : { kind: "address" as const, value: v };
                void save({ match: [...inbox.match, m] }).then(() => setAdding(""));
              }}
              aria-label="Add sender"
            />
          </span>
        )}
      </div>
      {editing && (
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <Toggle on={inbox.keepInInbox} onChange={(v) => void save({ keepInInbox: v })} label="Keep in main inbox" />
          <Toggle on={inbox.includeReplies} onChange={(v) => void save({ includeReplies: v })} label="Include my replies" />
          <span className="flex-1" />
          <Button
            className="s ghost"
            onClick={() =>
              void attempt(async () => {
                await remove({ sessionToken: token, id: inbox.id });
                say(`${inbox.name} removed. No mail was deleted`);
                onDeleted();
              })
            }
          >
            Delete inbox
          </Button>
        </div>
      )}
      {!editing && (
        <span className="d3 text-[11.5px]">
          <Kbd keys={["B"]} /> on any email makes another
        </span>
      )}
    </div>
  );
}
