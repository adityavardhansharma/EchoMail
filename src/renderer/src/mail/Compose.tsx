import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ago, fileSize, fileTag } from "../lib/format";
import { errorText, useMail } from "../lib/mail";
import { useKeys } from "../lib/keys";
import { Button } from "../ui/kit";

type Fields = { to: string; cc: string; bcc: string; subject: string; body: string; fromAddressId: Id<"addresses"> | null };
const TITLES = { new: "New message", reply: "Reply", replyAll: "Reply all", forward: "Forward" } as const;
const MAX_TOTAL = 30 * 1024 * 1024;

/** Our own select: a keycap button that opens a menu, never a native widget. */
function FromPicker({ value, onChange }: { value: Id<"addresses"> | null; onChange: (id: Id<"addresses">) => void }) {
  const { token } = useMail();
  const addresses = useQuery(api.domains.addresses, { sessionToken: token }) ?? [];
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const current = addresses.find((a) => a.id === value);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === "ArrowDown") setHi((h) => Math.min(addresses.length - 1, h + 1));
      else if (e.key === "ArrowUp") setHi((h) => Math.max(0, h - 1));
      else if (e.key === "Enter" && addresses[hi]) {
        e.preventDefault();
        onChange(addresses[hi].id);
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, hi, addresses, onChange]);

  if (!addresses.length) return <span className="d3">Add an address under Domains first.</span>;
  return (
    <span className="relative flex items-center gap-2.5">
      <button type="button" className="flex items-center gap-2.5 border-0 bg-transparent p-0" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <span>{current?.displayName ?? current?.address.split("@")[0] ?? "Choose"}</span>
        <span className="mono d3">{current?.address}</span>
        {current && !current.canSend && <span className="tg h">can't send yet</span>}
      </button>
      {open && (
        <div className="menu" style={{ top: 28, left: -10 }} role="listbox">
          {addresses.map((a, i) => (
            <button key={a.id} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onClick={() => (onChange(a.id), setOpen(false))}>
              <span className="mono flex-1">{a.address}</span>
              {!a.canSend && <span className="d3">DNS pending</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function Compose({ draftId, onClose, onSent }: { draftId: Id<"drafts">; onClose: () => void; onSent: (threadId: Id<"threads">) => void }) {
  const { token, say } = useMail();
  const draft = useQuery(api.drafts.get, { sessionToken: token, draftId });
  const save = useMutation(api.drafts.save);
  const discard = useMutation(api.drafts.discard);
  const attach = useMutation(api.drafts.attach);
  const detach = useMutation(api.drafts.detach);
  const uploadTarget = useAction(api.files.uploadTarget);
  const send = useAction(api.sendActions.send);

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
      setF({ to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, fromAddressId: draft.fromAddressId });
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

  const set = (k: keyof Fields, value: string) => {
    setF((cur) => (cur ? { ...cur, [k]: value } : cur));
    pending.current = { ...pending.current, [k]: value };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 600);
  };

  const upload = useCallback(
    async (files: File[]) => {
      const current = (draft?.attachments ?? []).reduce((s, a) => s + a.size, 0);
      const adding = files.reduce((s, x) => s + x.size, 0);
      if (current + adding > MAX_TOTAL) {
        setError("Attachments can add up to 30 MB per email.");
        return;
      }
      for (const file of files) {
        setUploads((u) => [...u, file.name]);
        try {
          const t = await uploadTarget({ sessionToken: token });
          if (!t.ok) throw new Error(t.error);
          const type = file.type || "application/octet-stream";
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
        } catch (e) {
          setError(`${file.name}: ${errorText(e)}`);
        } finally {
          setUploads((u) => u.filter((n) => n !== file.name));
        }
      }
    },
    [attach, draft?.attachments, draftId, token, uploadTarget],
  );

  const doSend = useCallback(async () => {
    if (sending || uploads.length) return;
    setSending(true);
    setError(null);
    await flush();
    const r = await send({ sessionToken: token, draftId });
    setSending(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    say("Sent");
    onSent(r.threadId);
  }, [draftId, flush, onSent, say, send, sending, token, uploads.length]);

  const close = useCallback(async () => {
    await flush();
    say("Kept as draft");
    onClose();
  }, [flush, onClose, say]);

  useKeys(
    {
      "mod+Enter": () => void doSend(),
      Escape: () => void close(),
      "mod+u": () => fileInput.current?.click(),
      "mod+shift+Backspace": async () => {
        if (timer.current) clearTimeout(timer.current);
        pending.current = {};
        await discard({ sessionToken: token, draftId });
        say("Draft discarded");
        onClose();
      },
    },
    { inFields: ["mod+Enter", "Escape", "mod+u", "mod+shift+Backspace"] },
  );

  if (draft === null) return <div className="pane empty d3">This draft was sent or discarded.</div>;
  if (!f || !draft) return <div className="pane" aria-busy />;

  const words = f.body.trim() ? f.body.trim().split(/\s+/).length : 0;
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
        <span className="echo-hint mono d3">
          <span className="k">Esc</span>keep as draft
        </span>
      </div>
      <div className="fl">
        <span className="d3">From</span>
        <FromPicker value={f.fromAddressId} onChange={(id) => set("fromAddressId", id)} />
      </div>
      <div className="fl">
        <span className="d3">To</span>
        <span className="flex items-center gap-2">
          <input ref={toRef} value={f.to} onChange={(e) => set("to", e.target.value)} placeholder="name@example.com, …" spellCheck={false} aria-label="To" />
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
            <input value={f.cc} onChange={(e) => set("cc", e.target.value)} spellCheck={false} aria-label="Cc" />
          </div>
          <div className="fl">
            <span className="d3">Bcc</span>
            <input value={f.bcc} onChange={(e) => set("bcc", e.target.value)} spellCheck={false} aria-label="Bcc" />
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
      <div className="flex h-14 flex-none items-center gap-2.5 border-t border-line px-5">
        <Button variant="primary" keys={["Ctrl", "↵"]} busy={sending} disabled={uploads.length > 0} onClick={() => void doSend()}>
          {sending ? "Sending…" : "Send"}
        </Button>
        <Button variant="ghost" keys={["Ctrl", "U"]} onClick={() => fileInput.current?.click()}>
          Attach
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
        <span className="mono d3">{`${words} words`}</span>
        <Button
          variant="ghost"
          onClick={async () => {
            if (timer.current) clearTimeout(timer.current);
            pending.current = {};
            await discard({ sessionToken: token, draftId });
            say("Draft discarded");
            onClose();
          }}
        >
          Discard
        </Button>
      </div>
    </div>
  );
}
