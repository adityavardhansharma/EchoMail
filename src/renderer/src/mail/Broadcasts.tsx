// Broadcasts: compose with blocks, preview (desktop, phone, dark), send a test, send now or later, then the report.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { useQuery } from "convex-helpers/react/cache";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { broadcastProblem, renderBroadcast, toBlock, type StoredBlock } from "../../../../convex/lib/lists";
import { longTime, plural, shortTime } from "../lib/format";
import { useKeys } from "../lib/keys";
import { errorText, useMail } from "../lib/mail";
import { Button, ErrorNote } from "../ui/kit";
import { EmptyStage, NothingOpen } from "./Empty";
import { WhenPicker } from "./Pickers";

type B = NonNullable<FunctionReturnType<typeof api.broadcasts.get>>;
type Row = FunctionReturnType<typeof api.broadcasts.list>[number];

const STARTERS: { name: string; subject: string; blocks: StoredBlock[] }[] = [
  {
    name: "Announcement",
    subject: "Something new: {{firstName|friend}}, take a look",
    blocks: [
      { type: "heading", text: "Introducing the thing we've been building" },
      { type: "text", text: "Hi {{firstName|there}},\n\nOne paragraph about what's new and why it matters to you." },
      { type: "button", label: "See what's new", url: "https://" },
      { type: "text", text: "Thanks for reading,\nThe team" },
    ],
  },
  {
    name: "Newsletter",
    subject: "This month at a glance",
    blocks: [
      { type: "heading", text: "This month" },
      { type: "text", text: "Hi {{firstName|there}}, here's what happened." },
      { type: "divider" },
      { type: "heading", text: "First story" },
      { type: "text", text: "A few lines. **Bold** and [links](https://example.com) work." },
      { type: "divider" },
      { type: "heading", text: "Second story" },
      { type: "text", text: "A few more lines." },
    ],
  },
];

const BLOCK_LABEL: Record<StoredBlock["type"], string> = { heading: "Heading", text: "Text", image: "Image", button: "Button", divider: "Divider" };
const STATUS_TAG: Record<string, string> = { draft: "draft", scheduled: "scheduled", sending: "sending", sent: "sent", failed: "stopped" };

/** Remote images in the preview go through the app's image proxy, like mail does. */
function proxied(html: string): string {
  if (!window.echo.imageProxy) return html;
  return html.replace(/<img src="(https:[^"]+)"/g, (_m, u: string) => `<img src="${window.echo.imageProxy}${encodeURIComponent(u.replace(/&amp;/g, "&"))}"`);
}

function BlockEditor({ b, onChange, onMove, onRemove, first, last }: { b: StoredBlock; onChange: (b: StoredBlock) => void; onMove: (d: -1 | 1) => void; onRemove: () => void; first: boolean; last: boolean }) {
  return (
    <div className="card flex flex-col gap-2 p-3">
      <div className="flex items-center gap-2">
        <span className="d3 flex-1 text-[11.5px] font-medium">{BLOCK_LABEL[b.type]}</span>
        <button className="winbtn !h-6 !w-6" disabled={first} onClick={() => onMove(-1)} aria-label="Move up">
          ↑
        </button>
        <button className="winbtn !h-6 !w-6" disabled={last} onClick={() => onMove(1)} aria-label="Move down">
          ↓
        </button>
        <button className="winbtn !h-6 !w-6" onClick={onRemove} aria-label="Remove block">
          ×
        </button>
      </div>
      {b.type === "heading" && (
        <span className="inp">
          <input value={b.text ?? ""} onChange={(e) => onChange({ ...b, text: e.target.value })} placeholder="Heading" aria-label="Heading" />
        </span>
      )}
      {b.type === "text" && <textarea className="plain" style={{ minHeight: 90 }} value={b.text ?? ""} onChange={(e) => onChange({ ...b, text: e.target.value })} placeholder="Text. **bold**, _italic_, [link](https://…)" />}
      {b.type === "image" && (
        <>
          <span className="inp mono">
            <input value={b.url ?? ""} onChange={(e) => onChange({ ...b, url: e.target.value })} placeholder="https://… image link" aria-label="Image link" />
          </span>
          <div className="flex gap-2">
            <span className="inp flex-1">
              <input value={b.alt ?? ""} onChange={(e) => onChange({ ...b, alt: e.target.value })} placeholder="Describe the image" aria-label="Alt text" />
            </span>
            <span className="inp mono flex-1">
              <input value={b.href ?? ""} onChange={(e) => onChange({ ...b, href: e.target.value })} placeholder="Links to (optional)" aria-label="Image link target" />
            </span>
          </div>
        </>
      )}
      {b.type === "button" && (
        <div className="flex gap-2">
          <span className="inp flex-1">
            <input value={b.label ?? ""} onChange={(e) => onChange({ ...b, label: e.target.value })} placeholder="Label" aria-label="Button label" />
          </span>
          <span className="inp mono flex-[2]">
            <input value={b.url ?? ""} onChange={(e) => onChange({ ...b, url: e.target.value })} placeholder="https://…" aria-label="Button link" />
          </span>
        </div>
      )}
    </div>
  );
}

function Editor({ b, onDuplicate, onDeleted }: { b: B; onDuplicate: (id: Id<"broadcasts">) => void; onDeleted: () => void }) {
  const { token, attempt, say } = useMail();
  const save = useMutation(api.broadcasts.save);
  const schedule = useMutation(api.broadcasts.schedule);
  const create = useMutation(api.broadcasts.create);
  const remove = useMutation(api.broadcasts.remove);
  const sendTest = useAction(api.broadcastActions.sendTest);
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const lists = useQuery(api.lists.all, { sessionToken: token }) ?? [];
  const settings = useQuery(api.settings.get, { sessionToken: token });
  const [d, setD] = useState(b);
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState<"desktop" | "phone">("desktop");
  const [dark, setDark] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmSend, setConfirmSend] = useState<number | "now" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contacts = useQuery(api.lists.contacts, d.listId ? { sessionToken: token, listId: d.listId, status: "subscribed" } : "skip");
  const reach = useQuery(api.lists.reach, d.listId ? { sessionToken: token, listId: d.listId, ...(d.segment ? { segment: d.segment } : {}) } : "skip");
  useEffect(() => setD(b), [b.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autosave half a second after the last change.
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      setDirty(false);
      void save({ sessionToken: token, id: d.id, name: d.name, subject: d.subject, preheader: d.preheader, blocks: d.blocks, segment: d.segment, ...(d.fromAddressId ? { fromAddressId: d.fromAddressId } : {}), ...(d.replyToAddressId ? { replyToAddressId: d.replyToAddressId } : {}), ...(d.listId ? { listId: d.listId } : {}) }).catch((e) => setError(errorText(e)));
    }, 500);
    return () => clearTimeout(t);
  }, [d, dirty, save, token]);
  const set = (patch: Partial<B>) => (setD((x) => ({ ...x, ...patch })), setDirty(true));
  const setBlocks = (blocks: StoredBlock[]) => set({ blocks });
  const from = addresses.find((a) => a.id === d.fromAddressId);
  useEffect(() => {
    if (!testTo && from) setTestTo(from.address);
  }, [from, testTo]);

  const sample = contacts?.contacts[0];
  const preview = useMemo(() => {
    const vars = sample ? { email: sample.email, name: sample.name ?? undefined, fields: sample.fields } : { email: "alex@example.com", name: "Alex Morgan", fields: {} };
    return proxied(renderBroadcast(d.blocks.map(toBlock), vars, { preheader: d.preheader, unsubscribeUrl: "#unsubscribe", postalAddress: settings?.postalAddress || "Your postal address (Settings › Broadcasts)", senderName: from?.displayName ?? from?.address ?? "You", dark }).html);
  }, [d.blocks, d.preheader, dark, from, sample, settings?.postalAddress]);
  const problem = broadcastProblem({ subject: d.subject, blocks: d.blocks.map(toBlock), postalAddress: settings?.postalAddress });
  const tagsKnown = contacts?.tags ?? [];
  const fieldsKnown = contacts?.fields ?? [];
  const seg = d.segment ?? {};
  const setSeg = (patch: NonNullable<B["segment"]>) => {
    const next = { ...seg, ...patch };
    const empty = !next.tags?.length && !next.field?.key && !next.engagement;
    set({ segment: empty ? null : next });
  };
  const flush = async () => {
    setDirty(false);
    await save({ sessionToken: token, id: d.id, name: d.name, subject: d.subject, preheader: d.preheader, blocks: d.blocks, segment: d.segment });
  };
  const go = async (at?: number) => {
    setError(null);
    try {
      await flush();
      const r = await schedule({ sessionToken: token, id: d.id, ...(at ? { at } : {}) });
      say(at ? `Scheduled for ${longTime(r.sendAt)}` : `Sending to ${plural(reach ?? 0, "person", "people")}`);
    } catch (e) {
      setError(errorText(e));
    }
    setConfirmSend(null);
  };
  useKeys({ "mod+enter": () => !problem && setConfirmSend("now"), "mod+shift+enter": () => !problem && setPicking(true) }, { inFields: ["mod+enter", "mod+shift+enter"] });

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      <div className="scroll min-w-0 flex-1 border-line lg:max-w-[560px] lg:border-r">
        <div className="flex flex-col gap-4 px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="inp flex-1 !h-8">
              <input value={d.name} onChange={(e) => set({ name: e.target.value })} aria-label="Broadcast name" className="!font-semibold" />
            </span>
            {d.isTemplate && <span className="tg">template</span>}
            {d.status === "failed" && <span className="tg h">stopped</span>}
          </div>
          {d.error && <div className="error">{d.error}{d.sentCount > 0 ? ` · ${d.sentCount} of ${d.recipients} sent. Send again to resume with the rest.` : ""}</div>}
          <div className="grid grid-cols-1 gap-3">
            <div>
              <span className="label">From</span>
              <div className="seg flex-wrap">
                {addresses.map((a) => (
                  <button key={a.id} aria-selected={d.fromAddressId === a.id} onClick={() => set({ fromAddressId: a.id, ...(d.replyToAddressId ? {} : { replyToAddressId: a.id }) })}>
                    <span className="mono">{a.address}</span>
                    {!a.canSend && <span className="d3 ml-1">DNS</span>}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="label">Replies land in</span>
              <div className="seg flex-wrap">
                {addresses.map((a) => (
                  <button key={a.id} aria-selected={(d.replyToAddressId ?? d.fromAddressId) === a.id} onClick={() => set({ replyToAddressId: a.id })}>
                    <span className="mono">{a.address}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div>
            <span className="label">Subject</span>
            <span className="inp">
              <input value={d.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="News from us, {{firstName|friend}}" aria-label="Subject" />
            </span>
          </div>
          <div>
            <span className="label">Preview text (shown after the subject in most inboxes)</span>
            <span className="inp">
              <input value={d.preheader} onChange={(e) => set({ preheader: e.target.value })} aria-label="Preview text" />
            </span>
          </div>
          <div>
            <span className="label">To</span>
            <div className="seg flex-wrap">
              {lists.map((l) => (
                <button key={l.id} aria-selected={d.listId === l.id} onClick={() => set({ listId: l.id, segment: null })}>
                  {l.name} <span className="mono d3 ml-1">{l.counts.subscribed}</span>
                </button>
              ))}
            </div>
            {!lists.length && <span className="d3 text-[12px]">Make a list under Lists first.</span>}
            {d.listId && (
              <div className="mt-2 flex flex-col gap-2 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="d3 w-[78px]">tagged</span>
                  {tagsKnown.map((t) => {
                    const on = seg.tags?.includes(t);
                    return (
                      <button key={t} className={`tg ${on ? "x" : ""}`} onClick={() => setSeg({ tags: on ? seg.tags!.filter((x) => x !== t) : [...(seg.tags ?? []), t] })}>
                        {t}
                      </button>
                    );
                  })}
                  {!tagsKnown.length && <span className="d3">no tags on this list</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="d3 w-[78px]">field</span>
                  <div className="seg flex-wrap">
                    <button aria-selected={!seg.field} onClick={() => setSeg({ field: undefined })}>
                      any
                    </button>
                    {fieldsKnown.map((f) => (
                      <button key={f} aria-selected={seg.field?.key === f} onClick={() => setSeg({ field: { key: f, value: seg.field?.value ?? "" } })}>
                        {f}
                      </button>
                    ))}
                  </div>
                  {seg.field && (
                    <span className="inp !h-7 w-[140px]">
                      <input value={seg.field.value} placeholder="is… (blank = has any)" onChange={(e) => setSeg({ field: { key: seg.field!.key, value: e.target.value } })} aria-label="Field value" />
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="d3 w-[78px]">engagement</span>
                  <div className="seg flex-wrap">
                    {([undefined, "opened", "clicked", "notOpened"] as const).map((e) => (
                      <button key={e ?? "any"} aria-selected={seg.engagement === e} onClick={() => setSeg({ engagement: e })}>
                        {e === undefined ? "anyone" : e === "opened" ? "opened before" : e === "clicked" ? "clicked before" : "never opened"}
                      </button>
                    ))}
                  </div>
                </div>
                <span className="mono d2">reaches {plural(reach ?? 0, "person", "people")}</span>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span className="label !mb-0">Content</span>
            {d.blocks.map((blk, i) => (
              <BlockEditor
                key={i}
                b={blk}
                first={i === 0}
                last={i === d.blocks.length - 1}
                onChange={(nb) => setBlocks(d.blocks.map((x, j) => (j === i ? nb : x)))}
                onRemove={() => setBlocks(d.blocks.filter((_, j) => j !== i))}
                onMove={(dir) => {
                  const next = [...d.blocks];
                  const [m] = next.splice(i, 1);
                  next.splice(i + dir, 0, m);
                  setBlocks(next);
                }}
              />
            ))}
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(BLOCK_LABEL) as StoredBlock["type"][]).map((t) => (
                <Button key={t} className="s ghost" onClick={() => setBlocks([...d.blocks, t === "divider" ? { type: t } : { type: t, ...(t === "heading" || t === "text" ? { text: "" } : t === "button" ? { label: "", url: "https://" } : { url: "" }) }])}>
                  + {BLOCK_LABEL[t]}
                </Button>
              ))}
            </div>
            <span className="d3 text-[11.5px]">
              Variables: <span className="mono">{"{{firstName|there}} {{name}} {{email}} {{field.company}}"}</span>. An unsubscribe link and your postal address are added to every email.
            </span>
          </div>
          <ErrorNote>{error}</ErrorNote>
          {!d.isTemplate && (
            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inp mono !h-8 min-w-[160px] flex-1">
                  <input value={testTo} onChange={(e) => setTestTo(e.target.value)} aria-label="Send a test to" />
                </span>
                <Button
                  className="s"
                  busy={testing}
                  onClick={async () => {
                    setTesting(true);
                    setError(null);
                    await flush().catch(() => undefined);
                    const r = await sendTest({ sessionToken: token, id: d.id, to: testTo });
                    setTesting(false);
                    if (r.ok) say(`Test sent to ${testTo}`);
                    else setError(r.error);
                  }}
                >
                  Send test
                </Button>
              </div>
              {problem && <div className="note">{problem}</div>}
              {confirmSend !== null ? (
                <div className="card flex flex-wrap items-center gap-3 p-3">
                  <span className="min-w-0 flex-1 text-[12.5px]">
                    {confirmSend === "now" ? "Send now" : `Send ${longTime(confirmSend)}`} to <b className="font-semibold">{plural(reach ?? 0, "person", "people")}</b>. Each one counts toward your Resend quota.
                  </span>
                  <Button className="s" variant="primary" keys={["↵"]} onClick={() => void go(confirmSend === "now" ? undefined : confirmSend)}>
                    {confirmSend === "now" ? "Send" : "Schedule"}
                  </Button>
                  <Button className="s ghost" onClick={() => setConfirmSend(null)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" keys={["Ctrl", "↵"]} disabled={!!problem || !reach} onClick={() => setConfirmSend("now")}>
                    {d.status === "failed" ? "Send the rest" : "Send now"}
                  </Button>
                  <Button keys={["Ctrl", "⇧", "↵"]} disabled={!!problem || !reach} onClick={() => setPicking(true)}>
                    Schedule…
                  </Button>
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {d.isTemplate ? (
              <Button className="s" variant="primary" onClick={() => void attempt(() => create({ sessionToken: token, from: d.id })).then((id) => id && onDuplicate(id))}>
                Use this template
              </Button>
            ) : (
              <Button className="s ghost" onClick={() => void attempt(async () => {
                await flush();
                const id = await create({ sessionToken: token, from: d.id, name: `${d.name} template` });
                await save({ sessionToken: token, id, isTemplate: true });
                say("Saved as a template");
              })}>
                Save as template
              </Button>
            )}
            <Button className="s ghost" onClick={() => void attempt(() => create({ sessionToken: token, from: d.id })).then((id) => id && onDuplicate(id))}>
              Duplicate
            </Button>
            <span className="flex-1" />
            <Button className="s ghost" onClick={() => void attempt(() => remove({ sessionToken: token, id: d.id })).then(() => (say("Deleted"), onDeleted()))}>
              Delete
            </Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-[360px] min-w-0 flex-1 flex-col">
        <div className="ph">
          <span className="d3 text-[12px]">Preview{sample ? ` as ${sample.email}` : ""}</span>
          <span className="flex-1" />
          <div className="seg">
            <button aria-selected={view === "desktop"} onClick={() => setView("desktop")}>
              Desktop
            </button>
            <button aria-selected={view === "phone"} onClick={() => setView("phone")}>
              Phone
            </button>
          </div>
          <div className="seg">
            <button aria-selected={!dark} onClick={() => setDark(false)}>
              Light
            </button>
            <button aria-selected={dark} onClick={() => setDark(true)}>
              Dark
            </button>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-window p-4">
          <div className="flex w-full flex-col" style={{ maxWidth: view === "phone" ? 375 : 720 }}>
            <div className="mb-2 rounded-[8px] border border-line bg-raised px-3 py-2 text-[12px]">
              <div className="truncate font-semibold">{d.subject || "(no subject)"}</div>
              <div className="d3 truncate">{from?.address ?? "—"} · {d.preheader || "preview text"}</div>
            </div>
            <iframe title="Broadcast preview" sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={preview} className="w-full flex-1 rounded-[10px] border border-line" style={{ minHeight: 480, background: dark ? "#0b0b0c" : "#f4f4f5" }} />
          </div>
        </div>
      </div>
      {picking && <WhenPicker title="Send at" onClose={() => setPicking(false)} onPick={(at) => setConfirmSend(at)} />}
    </div>
  );
}

function Report({ id, onOpenReplies, onDuplicate }: { id: Id<"broadcasts">; onOpenReplies: (threadId: Id<"threads">) => void; onDuplicate: (id: Id<"broadcasts">) => void }) {
  const { token, attempt, say } = useMail();
  const [filter, setFilter] = useState<"all" | "opened" | "clicked" | "bounced" | "complained" | "failed">("all");
  const r = useQuery(api.broadcasts.report, { sessionToken: token, id, filter });
  const cancel = useMutation(api.broadcasts.cancel);
  const create = useMutation(api.broadcasts.create);
  if (!r) return <div className="pane" aria-busy />;
  const b = r.broadcast;
  const pct = (n: number) => (b.sentCount ? `${Math.round((n / b.sentCount) * 100)}%` : "–");
  const stats: [string, number | string, string?][] = [
    ["recipients", b.recipients],
    ["delivered", b.stats.delivered, pct(b.stats.delivered)],
    ["opened", b.stats.opened, pct(b.stats.opened)],
    ["clicked", b.stats.clicked, pct(b.stats.clicked)],
    ["bounced", b.stats.bounced],
    ["spam reports", b.stats.complained],
    ["unsubscribed", b.stats.unsubscribed],
    ["replies", r.replies],
  ];
  return (
    <div className="scroll min-w-0 flex-1">
      <div className="flex max-w-[900px] flex-col gap-4 px-6 py-5">
        <div>
          <span className="d3">
            {b.status === "scheduled" ? `Scheduled for ${longTime(b.sendAt!)}` : b.status === "sending" ? `Sending… ${b.sentCount} of ${b.recipients}` : `Sent ${b.sentAt ? longTime(b.sentAt) : ""}`} · {b.list ?? "list"} · {b.segmentLabel}
          </span>
          <h2 className="mt-1 mb-0 text-[20px] font-semibold tracking-[-0.02em]">{b.subject}</h2>
        </div>
        {b.status === "scheduled" && (
          <div className="flex gap-2">
            <Button className="s" onClick={() => void attempt(() => cancel({ sessionToken: token, id })).then(() => say("Back to a draft. Nothing was sent"))}>
              Cancel and edit
            </Button>
          </div>
        )}
        {b.status !== "scheduled" && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map(([k, n, p]) => (
              <div key={k} className="card px-3 py-2">
                <div className="flex items-baseline gap-2">
                  <span className="mono text-[18px]">{n}</span>
                  {p && <span className="mono d3">{p}</span>}
                </div>
                <div className="d3 text-[11px]">{k}</div>
              </div>
            ))}
          </div>
        )}
        {b.status !== "scheduled" && (
          <div className="flex flex-wrap gap-2">
            {b.threadId && (
              <Button className="s" onClick={() => onOpenReplies(b.threadId!)}>
                Replies · {r.replies}
              </Button>
            )}
            <Button className="s ghost" onClick={() => void attempt(() => create({ sessionToken: token, from: id })).then((nid) => nid && onDuplicate(nid))}>
              Duplicate
            </Button>
            <span className="d3 self-center text-[11.5px]">Opens and clicks need tracking turned on for the domain in Resend.</span>
          </div>
        )}
        {b.status !== "scheduled" && (
          <>
            <div className="seg w-fit flex-wrap">
              {(["all", "opened", "clicked", "bounced", "complained", "failed"] as const).map((f) => (
                <button key={f} aria-selected={filter === f} onClick={() => setFilter(f)}>
                  {f === "all" ? "Everyone" : f === "complained" ? "Spam reports" : f[0].toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
            <table className="tbl">
              <colgroup>
                <col />
                <col style={{ width: 110 }} />
                <col style={{ width: 110 }} />
                <col style={{ width: 110 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Recipient</th>
                  <th>Status</th>
                  <th>Opened</th>
                  <th>Clicked</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((s) => (
                  <tr key={s.id}>
                    <td className="mono" title={s.error ?? undefined}>
                      {s.email}
                    </td>
                    <td>{s.status}</td>
                    <td className="mono d3">{s.openedAt ? shortTime(s.openedAt) : "–"}</td>
                    <td className="mono d3">{s.clickedAt ? shortTime(s.clickedAt) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!r.rows.length && <div className="d3 p-4">Nobody here yet.</div>}
            {r.total > r.rows.length && <div className="d3 text-[12px]">Showing {r.rows.length} of {r.total}.</div>}
          </>
        )}
      </div>
    </div>
  );
}

export function BroadcastsScreen({ onOpenThread }: { onOpenThread: (threadId: Id<"threads">) => void }) {
  const { token, attempt } = useMail();
  const all = useQuery(api.broadcasts.list, { sessionToken: token });
  const create = useMutation(api.broadcasts.create);
  const [openId, setOpenId] = useState<Id<"broadcasts"> | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const rows = useMemo(() => (all ?? []).filter((b) => !b.isTemplate), [all]);
  const templates = useMemo(() => (all ?? []).filter((b) => b.isTemplate), [all]);
  const ordered = useMemo(() => [...rows, ...templates], [rows, templates]);
  const current = ordered.find((b) => b.id === openId) ?? ordered[0];
  const full = useQuery(api.broadcasts.get, current ? { sessionToken: token, id: current.id } : "skip");
  const step = useCallback(
    (d: number) => {
      const i = ordered.findIndex((b) => b.id === current?.id);
      const next = ordered[Math.max(0, Math.min(ordered.length - 1, i + d))];
      if (next) setOpenId(next.id);
    },
    [current?.id, ordered],
  );
  const listRef = useRef<HTMLDivElement>(null);
  useKeys({ j: () => step(1), k: () => step(-1), n: () => setNewMenu(true) });
  const startFrom = async (s?: (typeof STARTERS)[number]) => {
    setNewMenu(false);
    const id = await attempt(() => create({ sessionToken: token, ...(s ? { name: s.name, subject: s.subject, blocks: s.blocks } : {}) }));
    if (id) setOpenId(id);
  };

  if (!all) return <div className="pane" aria-busy />;
  const item = (b: Row) => (
    <button key={b.id} className={`dm ${b.id === current?.id ? "on" : ""}`} onClick={() => setOpenId(b.id)}>
      <span className={`st ${b.status === "sent" ? "ok" : b.status === "sending" || b.status === "scheduled" ? "wait" : b.status === "failed" ? "bad" : "none"}`} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{b.name}</span>
        <span className="mono d3 truncate">
          {b.isTemplate ? "template" : b.status === "sent" ? `${b.sentCount} sent · ${b.stats.opened} opened` : b.status === "scheduled" ? `sends ${shortTime(b.sendAt!)}` : STATUS_TAG[b.status]}
          {b.list ? ` · ${b.list}` : ""}
        </span>
      </span>
    </button>
  );
  return (
    <div className="panes">
      <div className="pane domains-list" ref={listRef}>
        <div className="ph">
          <span className="pt">Broadcasts</span>
          <span className="flex-1" />
          <span className="relative">
            <Button className="s" variant="primary" keys={["N"]} onClick={() => setNewMenu((m) => !m)}>
              New
            </Button>
            {newMenu && (
              <div className="menu" style={{ top: 30, right: 0 }}>
                <button onClick={() => void startFrom()}>
                  <span className="flex-1">Blank</span>
                </button>
                {STARTERS.map((s) => (
                  <button key={s.name} onClick={() => void startFrom(s)}>
                    <span className="flex-1">{s.name}</span>
                    <span className="d3">starter</span>
                  </button>
                ))}
              </div>
            )}
          </span>
        </div>
        <div className="scroll">
          {rows.map(item)}
          {templates.length > 0 && <div className="side-label">Templates</div>}
          {templates.map(item)}
        </div>
      </div>
      <div className="pane">
        {!current || !full ? (
          all.length ? (
            <NothingOpen text={current ? "Loading…" : "Pick a broadcast"} />
          ) : (
            <EmptyStage
              shape="arrow"
              title="No broadcasts yet"
              text="A broadcast is one email to everyone on a list, each copy with their own name and unsubscribe link."
              keys={[[["N"], "write one"]]}
            />
          )
        ) : full.status === "draft" || full.status === "failed" || full.isTemplate ? (
          <Editor key={full.id} b={full} onDuplicate={setOpenId} onDeleted={() => setOpenId(null)} />
        ) : (
          <Report id={full.id} onOpenReplies={onOpenThread} onDuplicate={setOpenId} />
        )}
      </div>
    </div>
  );
}
