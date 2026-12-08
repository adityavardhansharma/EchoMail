import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, fileSize, fileTag, longTime } from "../lib/format";
import { fillTemplate, firstNameOf, withSignature } from "../../../../convex/lib/templates";
import { parseAddressList } from "../../../../convex/lib/mail";
import { WhenPicker } from "./Pickers";
import { errorText, useMail } from "../lib/mail";
import { useKeys } from "../lib/keys";
import { useOffline } from "../lib/offline";
import { Button } from "../ui/kit";

type Fields = { to: string; cc: string; bcc: string; subject: string; body: string; fromAddressId: Id<"addresses"> | null; fromAliasId: Id<"aliases"> | null; followUpDays: number };

/** Address field with ranked suggestions from people you've written with. */
const RecipientInput = memo(function RecipientInput({ value, onChange, label, inputRef }: { value: string; onChange: (v: string) => void; label: string; inputRef?: React.Ref<HTMLInputElement> }) {
  const { token } = useMail();
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(0);
  const lastPart = value.split(/[,;]/).pop()!.trim();
  // Ask for suggestions once typing pauses (150 ms), not on every keystroke.
  const [q, setQ] = useState(lastPart);
  useEffect(() => {
    const t = setTimeout(() => setQ(lastPart), 150);
    return () => clearTimeout(t);
  }, [lastPart]);
  const live = useQuery(api.people.suggest, focused && q.length >= 1 && !q.includes("@") ? { sessionToken: token, q } : focused && q.length >= 2 ? { sessionToken: token, q } : "skip");
  // While the next answer loads, keep the last one (narrowed to what's typed) instead of closing the menu.
  const lastPeople = useRef<NonNullable<typeof live>>([]);
  useEffect(() => {
    if (live) lastPeople.current = live;
  }, [live]);
  const asking = focused && lastPart.length >= 1;
  const people = useMemo(() => {
    if (live && q === lastPart) return live;
    if (!asking) return live ?? [];
    const needle = lastPart.toLowerCase();
    return (live ?? lastPeople.current).filter((p) => p.address.toLowerCase().includes(needle) || !!p.name?.toLowerCase().includes(needle));
  }, [live, q, lastPart, asking]);
  const shown = people.filter((p) => !value.toLowerCase().includes(`${p.address}`) || lastPart === p.address).slice(0, 6);
  useEffect(() => setHi(0), [lastPart]);
  const pick = (p: { address: string; name: string | null }) => {
    const parts = value.split(/[,;]/);
    parts.pop();
    const formatted = p.name && !/[",;<>@]/.test(p.name) ? `${p.name} <${p.address}>` : p.address;
    onChange([...parts.map((x) => x.trim()).filter(Boolean), formatted].join(", ") + ", ");
  };
  return (
    <span className="relative flex min-w-0 flex-1">
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        onKeyDown={(e) => {
          if (!shown.length || !lastPart) return;
          if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(shown.length - 1, h + 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
          else if (e.key === "Enter" || e.key === "Tab") (e.preventDefault(), pick(shown[hi]));
        }}
        placeholder="name@example.com, …"
        spellCheck={false}
        aria-label={label}
        autoComplete="off"
      />
      {focused && lastPart && shown.length > 0 && (
        <div className="menu" style={{ top: 30, left: -10 }} role="listbox">
          {shown.map((p, i) => (
            <button key={p.address} role="option" aria-selected={i === hi} onMouseDown={(e) => (e.preventDefault(), pick(p))} onMouseEnter={() => setHi(i)}>
              <i className="g x person" />
              {/* Until a real name is known, show the address alone rather than dressing its local part up as a name. */}
              {p.name ? (
                <>
                  <span className="flex-1 truncate">{p.name}</span>
                  <span className="mono d3">{p.address}</span>
                </>
              ) : (
                <span className="mono flex-1 truncate">{p.address}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </span>
  );
});

/** Ctrl+; — templates replace the subject when it's empty; snippets go in at the cursor. */
function TemplatePicker({ onPick, onClose }: { onPick: (t: { kind: "template" | "snippet"; subject: string | null; body: string }) => void; onClose: () => void }) {
  const { token } = useMail();
  const all = useQuery(api.templates.list, { sessionToken: token }) ?? [];
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const shown = all.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog flex flex-col gap-3" style={{ width: "min(440px, 100%)" }} role="dialog" aria-label="Templates">
        <b className="font-semibold">Templates and snippets</b>
        <div className="inp">
          <input
            autoFocus
            value={q}
            placeholder="Find a template"
            onChange={(e) => (setQ(e.target.value), setHi(0))}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(shown.length - 1, h + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
              else if (e.key === "Enter" && shown[hi]) (e.preventDefault(), onClose(), onPick(shown[hi]));
              else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onClose());
            }}
            aria-label="Find a template"
          />
        </div>
        <div className="menu static w-full animate-none border-0 bg-transparent p-0 shadow-none">
          {shown.map((t, i) => (
            <button key={t.id} aria-selected={i === hi} onMouseEnter={() => setHi(i)} onClick={() => (onClose(), onPick(t))}>
              <span className="mono d3 w-16">{t.kind}</span>
              <span className="flex-1 truncate">{t.name}</span>
            </button>
          ))}
          {!all.length && <div className="d3 px-2.5 py-2 text-[12.5px]">No templates yet. Add them in Settings › Writing.</div>}
        </div>
      </div>
    </div>
  );
}
// Footer icons: 12px, 1.3 stroke, round caps (the window controls' family).
const CLOCK = "M6 1.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8ZM6 3.6V6l1.6 1";
const CLIP = "M9.4 5.6 5.7 9.3a2.3 2.3 0 0 1-3.3-3.3l4-4a1.5 1.5 0 0 1 2.2 2.2L4.8 8a.75.75 0 0 1-1.1-1.1l3.4-3.4";
const TEMPLATE = "M2 2.5h8M2 5h8M2 7.5h4.5M2 10h3M8.6 7.2v3.6M6.8 9h3.6";
const TRASH = "M2.2 3.3h7.6M4.6 3.3V2.2h2.8v1.1M3.2 3.3l.5 6.6c0 .3.3.5.6.5h3.4c.3 0 .6-.2.6-.5l.5-6.6";
function FootIcon({ d }: { d: string }) {
  return (
    <svg className="foot-ico" width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Same count as splitting the trimmed body on whitespace, without building the array, and a beat behind typing. */
const WordCount = memo(function WordCount({ body }: { body: string }) {
  const later = useDeferredValue(body);
  const words = useMemo(() => {
    let n = 0;
    const re = /\S+/g;
    while (re.exec(later)) n++;
    return n;
  }, [later]);
  return <span className="compose-words mono d3">{`${words} words`}</span>;
});

const TITLES = { new: "New message", reply: "Reply", replyAll: "Reply all", forward: "Forward" } as const;
const MAX_TOTAL = 30 * 1024 * 1024;

type FromValue = { addressId: Id<"addresses"> | null; aliasId: Id<"aliases"> | null };

/** Our own select: addresses and aliases, keyboard-driven, never a native widget. */
const FromPicker = memo(function FromPicker({ value, onChange }: { value: FromValue; onChange: (v: FromValue) => void }) {
  const { token } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const aliases = useQuery(api.aliases.sendable, { sessionToken: token }) ?? [];
  const team = useQuery(api.shared.sendable, { sessionToken: token }) ?? [];
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const options = [
    ...addresses.map((a) => ({ key: a.id, label: a.displayName ?? a.address.split("@")[0], address: a.address, canSend: a.canSend, alias: false, pick: { addressId: a.id, aliasId: null } as FromValue })),
    ...aliases.map((a) => ({ key: a.id, label: a.label, address: a.address, canSend: a.canSend, alias: true, pick: { addressId: value.addressId, aliasId: a.id } as FromValue })),
    ...team.map((a) => ({ key: a.id, label: a.displayName ?? `${a.address.split("@")[0]} · team`, address: a.address, canSend: a.canSend, alias: false, pick: { addressId: a.id, aliasId: null } as FromValue })),
  ];
  const current = value.aliasId ? options.find((o) => o.key === value.aliasId) : options.find((o) => o.key === value.addressId && !o.alias);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === "ArrowDown") setHi((h) => Math.min(options.length - 1, h + 1));
      else if (e.key === "ArrowUp") setHi((h) => Math.max(0, h - 1));
      else if (e.key === "Enter" && options[hi]) {
        e.preventDefault();
        onChange(options[hi].pick);
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, hi, options, onChange]);

  if (!options.length) return <span className="d3">Add an address under Domains first.</span>;
  return (
    <span className="relative flex items-center gap-2.5">
      <button type="button" className="flex items-center gap-2.5 border-0 bg-transparent p-0" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <span>{current?.alias ? "Alias" : (current?.label ?? "Choose")}</span>
        <span className="mono d3">{current?.address}</span>
        {current?.alias && <span className="tg">{current.label}</span>}
        {current && !current.canSend && <span className="tg h">can't send yet</span>}
      </button>
      {open && (
        <div className="menu" style={{ top: 28, left: -10, maxHeight: 320, overflowY: "auto" }} role="listbox">
          {options.map((o, i) => (
            <button key={o.key} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onClick={() => (onChange(o.pick), setOpen(false))}>
              <span className="mono flex-1 truncate">{o.address}</span>
              {o.alias && <span className="d3 truncate">{o.label}</span>}
              {!o.canSend && <span className="d3">DNS pending</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
});

export function Compose({
  draftId,
  onClose,
  onSent,
  onQueued,
  onPopOut,
  onPopIn,
}: {
  draftId: Id<"drafts">;
  onClose: () => void;
  onSent: (threadId: Id<"threads">) => void;
  onQueued: (q: { draftId: Id<"drafts">; sendAt: number; kind: "undo" | "later" }) => void;
  /** Main window: move this draft into its own window. */
  onPopOut?: () => void;
  /** Pop-out window: put the draft back in the main window. */
  onPopIn?: () => void;
}) {
  const { token, say } = useMail();
  const offline = useOffline();
  useEffect(() => window.echo.spellcheckOn?.(), []); // the checker loads with the first draft, not at launch
  const draft = useQuery(api.drafts.get, { sessionToken: token, draftId });
  const save = useMutation(api.drafts.save);
  const discard = useMutation(api.drafts.discard);
  const attach = useAction(api.files.attachUpload);
  const attachReceipt = useMutation(api.drafts.attachReceipt);
  const detach = useMutation(api.drafts.detach);
  const uploadTarget = useAction(api.files.uploadTarget);
  const send = useAction(api.sendActions.send);
  const queue = useMutation(api.drafts.queueSend);
  const cancelSend = useMutation(api.drafts.cancelSend);
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const me = useQuery(api.sessions.me, { sessionToken: token });
  const settings = useQuery(api.settings.get, { sessionToken: token });
  const [picker, setPicker] = useState<"later" | "templates" | null>(null);

  const [f, setF] = useState<Fields | null>(null);
  const [showCc, setShowCc] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [uploads, setUploads] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const pending = useRef<Partial<Fields>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Load once per draft; after that local state leads and autosave follows.
  useEffect(() => {
    if (draft && !f) {
      setF({ to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, fromAddressId: draft.fromAddressId, fromAliasId: draft.fromAliasId, followUpDays: draft.followUpDays ?? 0 });
      setShowCc(!!(draft.cc || draft.bcc));
      setSavedAt(draft.updatedAt);
      if (draft.error) setError(draft.error);
      requestAnimationFrame(() => {
        if (!draft.to) toRef.current?.focus();
        else {
          body.current?.focus();
          body.current?.setSelectionRange(0, 0);
        }
      });
    }
  }, [draft, f]);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const p = pending.current;
    pending.current = {};
    if (!Object.keys(p).length) return;
    try {
      await save({ sessionToken: token, draftId, ...p, fromAddressId: p.fromAddressId ?? undefined });
      setSavedAt(Date.now());
    } catch (e) {
      setError(errorText(e));
    }
  }, [draftId, save, token]);

  useEffect(() => () => void flush(), [flush]);

  const setMany = (patch: Partial<Fields>) => {
    setF((cur) => (cur ? { ...cur, ...patch } : cur));
    pending.current = { ...pending.current, ...patch };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 600);
  };
  const set = (k: keyof Fields, value: string | number) => setMany({ [k]: value } as Partial<Fields>);

  /** Changing From swaps the signature in place. Aliases carry no signature: they must not reveal you. */
  const changeFrom = (v: FromValue) => {
    if (!f) return;
    const sigOf = (addressId: Id<"addresses"> | null, aliasId: Id<"aliases"> | null) => (aliasId ? undefined : (addresses.find((a) => a.id === addressId)?.signature ?? undefined));
    const body = withSignature(f.body, sigOf(f.fromAddressId, f.fromAliasId), sigOf(v.addressId, v.aliasId));
    setMany({ fromAddressId: v.addressId, fromAliasId: v.aliasId, body });
  };

  const insertTemplate = (t: { kind: "template" | "snippet"; subject: string | null; body: string }) => {
    if (!f) return;
    const first = parseAddressList(f.to)[0];
    const from = addresses.find((a) => a.id === f.fromAddressId);
    const vars = {
      firstName: firstNameOf(first?.name, first?.address),
      name: first?.name ?? first?.address,
      email: first?.address,
      myName: from?.displayName ?? me?.username,
      myEmail: from?.address,
      date: new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }),
    };
    const text = fillTemplate(t.body, vars);
    const el = body.current;
    const at = el ? el.selectionStart : 0;
    const next = f.body.slice(0, at) + text + f.body.slice(at);
    setMany({ body: next, ...(t.kind === "template" && t.subject && !f.subject.trim() ? { subject: fillTemplate(t.subject, vars) } : {}) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + text.length, at + text.length);
    });
  };

  const upload = useCallback(
    async (files: File[]) => {
      const current = (draft?.attachments ?? []).reduce((s, a) => s + a.size, 0);
      const adding = files.reduce((s, x) => s + x.size, 0);
      if (current + adding > MAX_TOTAL) {
        setError("Attachments can add up to 30 MB per email.");
        return;
      }
      // Upload files in parallel (using direct Cloudflare Edge Worker + signed receipt when configured).
      await Promise.all(
        files.map(async (file) => {
          setUploads((u) => [...u, file.name]);
          try {
            const type = file.type || "application/octet-stream";
            const t = await uploadTarget({ sessionToken: token, size: file.size, contentType: type, preferEdge: true });
            if (!t.ok) throw new Error(t.error);
            if (t.target.kind === "edge") {
              const res = await fetch(t.target.url, { method: "PUT", body: file, headers: { "Content-Type": type } });
              if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
              const body = (await res.json()) as { ok: boolean; key: string; size: number; contentType: string; exp: number; sig: string; error?: string };
              if (!body.ok) throw new Error(body.error ?? "Upload failed.");
              await attachReceipt({
                sessionToken: token,
                draftId,
                filename: file.name,
                receipt: { key: body.key, size: body.size, contentType: body.contentType, exp: body.exp, sig: body.sig },
              });
            } else {
              let blob: { kind: "r2"; key: string } | { kind: "convex"; storageId: Id<"_storage"> };
              if (t.target.kind === "r2") {
                const res = await fetch(t.target.url, { method: "PUT", body: file, headers: { "Content-Type": type } });
                if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
                blob = { kind: "r2", key: t.target.key };
              } else {
                const res = await fetch(t.target.url, { method: "POST", body: file, headers: { "Content-Type": type } });
                if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
                blob = { kind: "convex", storageId: ((await res.json()) as { storageId: Id<"_storage"> }).storageId };
              }
              await attach({ sessionToken: token, draftId, blob, filename: file.name, size: file.size, contentType: type });
            }
          } catch (e) {
            setError(`${file.name}: ${errorText(e)}`);
          } finally {
            setUploads((u) => u.filter((n) => n !== file.name));
          }
        }),
      );
    },
    [attach, attachReceipt, draft?.attachments, draftId, token, uploadTarget],
  );

  /** Send goes through the undo window (Settings › undo send); a time picks send later. */
  const doSend = useCallback(
    async (at?: number) => {
      if (sending || uploads.length) return;
      // Offline: don't hang on "Sending…". The edits are queued, and the outbox sends it once the connection is back.
      if (!offline.online && at === undefined) {
        void flush();
        offline.queue({ draftId, to: f?.to ?? "", subject: f?.subject ?? "", at: Date.now() });
        say("You're offline. It's in the outbox and sends as soon as you're back");
        return onClose();
      }
      setSending(true);
      setError(null);
      await flush();
      try {
        if (at === undefined && settings?.undoSeconds === 0) {
          // Undo send is off: send right away so errors show here.
          const r = await send({ sessionToken: token, draftId });
          setSending(false);
          if (!r.ok) return setError(r.error);
          say("Sent");
          return onSent(r.threadId);
        }
        const q = await queue({ sessionToken: token, draftId, at });
        setSending(false);
        onQueued({ draftId, sendAt: q.sendAt, kind: q.kind });
      } catch (e) {
        setSending(false);
        setError(errorText(e));
      }
    },
    [draftId, flush, onQueued, onSent, onClose, queue, say, send, sending, settings?.undoSeconds, token, uploads.length, offline, f?.to, f?.subject],
  );

  const close = useCallback(async () => {
    await flush();
    say("Kept as draft");
    onClose();
  }, [flush, onClose, say]);
  // Save first, so the other window opens on exactly what was typed.
  const swap = onPopOut ?? onPopIn;
  const moveWindow = useCallback(async () => {
    if (!swap) return;
    await flush();
    swap();
  }, [flush, swap]);

  useKeys(
    {
      "mod+Enter": () => void doSend(),
      "mod+shift+Enter": () => setPicker("later"),
      "mod+;": () => setPicker("templates"),
      "mod+shift+o": () => void moveWindow(),
      Escape: () => (picker ? setPicker(null) : void close()),
      "mod+u": () => fileInput.current?.click(),
      "mod+shift+Backspace": async () => {
        if (timer.current) clearTimeout(timer.current);
        pending.current = {};
        await discard({ sessionToken: token, draftId });
        say("Draft discarded");
        onClose();
      },
    },
    { inFields: ["mod+Enter", "mod+shift+Enter", "mod+;", "mod+shift+o", "Escape", "mod+u", "mod+shift+Backspace"], enabled: !picker },
  );

  if (draft === null) return <div className="pane empty d3">This draft was sent or discarded.</div>;
  if (!f || !draft) return <div className="pane" aria-busy />;

  if (draft.sendAt)
    return (
      <div className="pane empty">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="tg h">{draft.sendKind === "later" ? "Scheduled" : "Sending"}</span>
          <h2 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">{draft.subject || "(no subject)"}</h2>
          <p className="m-0 text-ink-soft">
            {draft.sendKind === "later" ? `Goes out ${longTime(draft.sendAt)}` : "Leaving in a moment"} to {draft.to}
          </p>
          <div className="mt-2 flex gap-2">
            <Button onClick={() => void cancelSend({ sessionToken: token, draftId }).then((r) => (r.ok ? say("Back to a draft") : say(r.error)))}>Edit instead</Button>
            <Button variant="primary" onClick={() => void send({ sessionToken: token, draftId }).then((r) => (r.ok ? (say("Sent"), onSent(r.threadId)) : say(r.error)))}>
              Send now
            </Button>
          </div>
        </div>
      </div>
    );

  return (
    <div
      className={`pane ${dropping ? "dropping" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        void upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="ph">
        <span className="pt">{TITLES[draft.mode]}</span>
        <span className="mono d3">{savedAt ? `draft saved ${ago(savedAt)}` : "draft"}</span>
        <span className="flex-1" />
        {swap && (
          <Button
            className="s ghost"
            keys={["Ctrl", "⇧", "O"]}
            title={onPopOut ? "Keep writing in its own window while you read other mail here" : "Put this draft back in the main window"}
            onClick={() => void moveWindow()}
          >
            {onPopOut ? "Pop out" : "Back to main window"}
          </Button>
        )}
        <Button className="s ghost" keys={["Esc"]} title="Save this draft and close the editor" onClick={() => void close()}>
          Save draft
        </Button>
        <button className="winbtn" aria-label="Close (kept as a draft)" title="Close · kept as a draft" onClick={() => void close()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="fl">
        <span className="d3">From</span>
        <FromPicker value={{ addressId: f.fromAddressId, aliasId: f.fromAliasId }} onChange={changeFrom} />
      </div>
      <div className="fl">
        <span className="d3">To</span>
        <span className="flex items-center gap-2">
          <RecipientInput inputRef={toRef} value={f.to} onChange={(v) => set("to", v)} label="To" />
          {!showCc && (
            <button type="button" className="btn ghost s" onClick={() => setShowCc(true)}>
              Cc Bcc
            </button>
          )}
        </span>
      </div>
      {showCc && (
        <>
          <div className="fl">
            <span className="d3">Cc</span>
            <RecipientInput value={f.cc} onChange={(v) => set("cc", v)} label="Cc" />
          </div>
          <div className="fl">
            <span className="d3">Bcc</span>
            <RecipientInput value={f.bcc} onChange={(v) => set("bcc", v)} label="Bcc" />
          </div>
        </>
      )}
      <div className="fl">
        <span className="d3">Subject</span>
        <input className="font-semibold" value={f.subject} onChange={(e) => set("subject", e.target.value)} aria-label="Subject" />
      </div>
      <textarea ref={body} className="compose-body" value={f.body} onChange={(e) => set("body", e.target.value)} aria-label="Message" spellCheck />
      {(draft.attachments.length > 0 || uploads.length > 0) && (
        <div className="atts" style={{ margin: "0 20px 12px 92px" }}>
          {draft.attachments.map((a) => (
            <span key={a.id} className="att">
              <span className="tg x">{fileTag(a.filename, a.contentType)}</span>
              <span className="e1">{a.filename}</span>
              <span className="mono d3">{fileSize(a.size)}</span>
              <button className="btn ghost s" aria-label={`Remove ${a.filename}`} onClick={() => void detach({ sessionToken: token, attachmentId: a.id })}>
                ×
              </button>
            </span>
          ))}
          {uploads.map((n) => (
            <span key={n} className="att dashed">
              <span className="spinner" />
              <span className="e1">{n}</span>
            </span>
          ))}
        </div>
      )}
      {error && (
        <div className="error mx-5 mb-3" role="alert">
          <span>{error}</span>
        </div>
      )}
      {picker === "later" && <WhenPicker title="Send later" onClose={() => setPicker(null)} onPick={(at) => void doSend(at)} />}
      {picker === "templates" && <TemplatePicker onClose={() => setPicker(null)} onPick={insertTemplate} />}
      <div className="compose-foot">
        <Button variant="primary" keys={["Ctrl", "↵"]} busy={sending} disabled={uploads.length > 0} onClick={() => void doSend()}>
          {sending ? "Sending…" : "Send"}
        </Button>
        <Button keys={["Ctrl", "⇧", "↵"]} onClick={() => setPicker("later")}>
          <FootIcon d={CLOCK} />
          Later
        </Button>
        <span className="foot-sep" aria-hidden />
        <Button variant="ghost" className="foot-tool" keys={["Ctrl", "U"]} aria-label="Attach files" title="Attach files" onClick={() => fileInput.current?.click()}>
          <FootIcon d={CLIP} />
          <span className="foot-lbl">Attach</span>
        </Button>
        <Button variant="ghost" className="foot-tool" keys={["Ctrl", ";"]} aria-label="Insert a template" title="Insert a template" onClick={() => setPicker("templates")}>
          <FootIcon d={TEMPLATE} />
          <span className="foot-lbl">Template</span>
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <span className="flex-1" />
        <button
          type="button"
          role="switch"
          aria-checked={!!f.followUpDays}
          className="foot-toggle"
          title="Bring the thread back if nobody replies"
          onClick={() => set("followUpDays", f.followUpDays ? 0 : 3)}
        >
          <span className={`sw ${f.followUpDays ? "on" : ""}`} aria-hidden />
          <span>
            {f.followUpDays ? `Back in ${f.followUpDays}d` : "Remind"}
            <span className="foot-lbl"> if no reply</span>
          </span>
        </button>
        <WordCount body={f.body} />
        <span className="foot-sep" aria-hidden />
        <Button
          variant="ghost"
          className="foot-tool"
          title="Discard this draft"
          aria-label="Discard this draft"
          onClick={async () => {
            if (timer.current) clearTimeout(timer.current);
            pending.current = {};
            await discard({ sessionToken: token, draftId });
            say("Draft discarded");
            onClose();
          }}
        >
          <FootIcon d={TRASH} />
          <span className="foot-lbl">Discard</span>
        </Button>
      </div>
    </div>
  );
}
