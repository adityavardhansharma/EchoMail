// Settings › Account and Data: two-factor sign-in, import, export, and deleting the account.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { ImportSource, ImportedWire } from "../../../shared/ipc";
import { ago, fileSize, plural } from "../lib/format";
import { errorText, useMail } from "../lib/mail";
import { useSession } from "../lib/session";
import { Button, ErrorNote, Field } from "../ui/kit";

function Row({ title, note, children }: { title: string; note?: React.ReactNode; children?: React.ReactNode }) {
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

// ---------------- two-factor ----------------

export function TwoFactor() {
  const { state } = useSession();
  const { token, say } = useMail();
  const me = state.status === "signedIn" ? state.me : undefined;
  const begin = useAction(api.account.beginTwoFactor);
  const confirm = useAction(api.account.confirmTwoFactor);
  const disable = useAction(api.account.disableTwoFactor);
  const [step, setStep] = useState<"idle" | "password" | "scan" | "off">("idle");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reset = () => (setStep("idle"), setPassword(""), setCode(""), setSetup(null), setError(null));
  const run = async (fn: () => Promise<{ ok: boolean; error?: string } & Record<string, unknown>>) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const on = !!me?.twoFactor;
  return (
    <div className="row-setting flex-wrap">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">Two-factor sign-in</span>
        <span className="text-[12px] text-ink-soft">
          {on ? "On. Signing in, and resetting your password with Resend, also asks for a code from your authenticator app." : "Off. Add a code from an authenticator app to every sign-in."}
        </span>
      </div>
      {step === "idle" && (
        <Button className="s" onClick={() => setStep(on ? "off" : "password")}>
          {on ? "Turn off…" : "Turn on…"}
        </Button>
      )}
      {step !== "idle" && (
        <form
          className="card mt-2 flex w-full flex-col gap-3 p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (step === "password") {
              const r = await run(() => begin({ sessionToken: token, password }));
              if (r?.ok) (setSetup(r as unknown as { secret: string; uri: string }), setStep("scan"), setPassword(""));
              else if (r) setError(r.error ?? null);
            } else if (step === "scan") {
              const r = await run(() => confirm({ sessionToken: token, code }));
              if (r?.ok) (reset(), say("Two-factor sign-in is on. Keep your recovery codes somewhere safe"));
              else if (r) setError(r.error ?? null);
            } else {
              const r = await run(() => disable({ sessionToken: token, password, code }));
              if (r?.ok) (reset(), say("Two-factor sign-in is off"));
              else if (r) setError(r.error ?? null);
            }
          }}
        >
          {step === "password" && <Field label="Your password" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />}
          {step === "scan" && setup && (
            <>
              <span className="text-[12.5px] text-ink-soft">In your authenticator app, add an account by entering this key (time-based, 6 digits):</span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="code mono select-text" data-selectable>
                  {setup.secret.match(/.{1,4}/g)?.join(" ")}
                </span>
                <Button className="s" onClick={() => (window.echo.copy(setup.secret), say("Key copied"))}>
                  Copy key
                </Button>
                <Button className="s ghost" onClick={() => (window.echo.copy(setup.uri), say("Setup link copied. Paste it into a password manager that supports one-time codes"))}>
                  Copy setup link
                </Button>
              </div>
              <Field label="Code from the app" mono autoFocus inputMode="numeric" autoComplete="one-time-code" placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} />
            </>
          )}
          {step === "off" && (
            <>
              <Field label="Your password" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
              <Field label="Code from the app, or a recovery code" mono value={code} onChange={(e) => setCode(e.target.value)} />
            </>
          )}
          <ErrorNote>{error}</ErrorNote>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" busy={busy} disabled={step === "password" ? !password : step === "scan" ? code.replace(/\D/g, "").length !== 6 : !password || !code}>
              {step === "password" ? "Continue" : step === "scan" ? "Turn on" : "Turn off"}
            </Button>
            <Button variant="ghost" onClick={reset}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---------------- import ----------------

type Upload = { kind: "r2"; key: string } | { kind: "convex"; storageId: Id<"_storage"> };
const HTML_INLINE_MAX = 400_000;
const ATTACHMENT_MAX = 50 * 1024 * 1024;
const BATCH_JSON_MAX = 3_000_000;

function bytesOf(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function useUploader() {
  const { token } = useMail();
  const target = useAction(api.files.uploadTarget);
  return useCallback(
    async (body: Blob, type: string): Promise<Upload> => {
      const t = await target({ sessionToken: token });
      if (!t.ok) throw new Error(t.error);
      if (t.target.kind === "r2") {
        const res = await fetch(t.target.url, { method: "PUT", body, headers: { "Content-Type": type } });
        if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
        return { kind: "r2", key: t.target.key };
      }
      const res = await fetch(t.target.url, { method: "POST", body, headers: { "Content-Type": type } });
      if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
      return { kind: "convex", storageId: ((await res.json()) as { storageId: Id<"_storage"> }).storageId };
    },
    [target, token],
  );
}

type ImportRow = FunctionReturnType<typeof api.imports.list>[number];

function ImportMail() {
  const { token, say } = useMail();
  const convex = useConvex();
  const imports = useQuery(api.imports.list, { sessionToken: token }) ?? [];
  const start = useMutation(api.imports.start);
  const addBatch = useMutation(api.imports.addBatch);
  const setStatus = useMutation(api.imports.setStatus);
  const remove = useMutation(api.imports.remove);
  const upload = useUploader();
  const [placeIn, setPlaceIn] = useState<"archive" | "inbox">("archive");
  const [running, setRunning] = useState<{ id: Id<"imports">; offset: number; size: number; format: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);

  const toServer = useCallback(
    async (m: ImportedWire, skipFiles: boolean) => {
      let html = m.html ?? undefined;
      let bodyBlob: Upload | undefined;
      if (!skipFiles && html && html.length > HTML_INLINE_MAX) {
        bodyBlob = await upload(new Blob([html], { type: "text/html" }), "text/html; charset=utf-8");
        html = undefined;
      }
      if (skipFiles) html = undefined;
      const attachments = [];
      if (!skipFiles) {
        for (const a of m.attachments) {
          if (a.size > ATTACHMENT_MAX) continue;
          const blob = await upload(new Blob([bytesOf(a.base64)], { type: a.contentType }), a.contentType);
          attachments.push({ filename: a.filename, contentType: a.contentType, ...(a.contentId ? { contentId: a.contentId } : {}), inline: a.inline, size: a.size, blob });
        }
      }
      return {
        ...(m.messageId ? { messageId: m.messageId } : {}),
        ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
        references: m.references.slice(-50),
        ...(m.from ? { from: m.from } : {}),
        to: m.to.slice(0, 100),
        cc: m.cc.slice(0, 100),
        bcc: m.bcc.slice(0, 100),
        replyTo: m.replyTo.slice(0, 10),
        subject: m.subject.slice(0, 998),
        date: m.date ?? Date.now(),
        text: skipFiles ? "" : m.text.slice(0, 200_000),
        ...(html ? { html } : {}),
        ...(bodyBlob ? { bodyBlob } : {}),
        attachments,
        labels: m.labels,
        system: m.system,
        ...(m.unread !== undefined ? { unread: m.unread } : {}),
        starred: m.starred,
        ...(m.listId ? { listId: m.listId.slice(0, 300) } : {}),
      };
    },
    [upload],
  );

  const run = useCallback(
    async (src: ImportSource, imp: { id: Id<"imports">; offset: number }) => {
      stop.current = false;
      setError(null);
      let offset = imp.offset;
      setRunning({ id: imp.id, offset, size: src.format === "mbox" ? src.size : (src.count ?? 1), format: src.format });
      try {
        for (;;) {
          if (stop.current) {
            await setStatus({ sessionToken: token, importId: imp.id, status: "paused" });
            say("Import paused. Resume it any time, even after a restart");
            break;
          }
          const chunk = await window.echo.mailFiles.readImport(src.handle, offset, 40);
          if (!chunk.ok) throw new Error(chunk.error);
          const ids = chunk.messages.map((m) => m.messageId).filter((x): x is string => !!x);
          const known = new Set(ids.length ? await convex.query(api.imports.known, { sessionToken: token, messageIds: ids }) : []);
          let batch: Awaited<ReturnType<typeof toServer>>[] = [];
          let size = 0;
          for (const m of chunk.messages) {
            const item = await toServer(m, !!m.messageId && known.has(m.messageId));
            const n = JSON.stringify(item).length;
            if (batch.length && size + n > BATCH_JSON_MAX) {
              // Mid-chunk batches keep the old offset: a crash here re-reads the chunk and dedupes.
              await addBatch({ sessionToken: token, importId: imp.id, offset, messages: batch });
              batch = [];
              size = 0;
            }
            batch.push(item);
            size += n;
          }
          await addBatch({ sessionToken: token, importId: imp.id, offset: chunk.nextOffset, messages: batch, failed: chunk.failed });
          offset = chunk.nextOffset;
          setRunning((r) => (r ? { ...r, offset } : r));
          if (chunk.done) {
            await setStatus({ sessionToken: token, importId: imp.id, status: "done" });
            say(`Imported ${src.name}`);
            break;
          }
        }
      } catch (e) {
        const msg = errorText(e);
        setError(msg);
        await setStatus({ sessionToken: token, importId: imp.id, status: "failed", error: msg }).catch(() => undefined);
      } finally {
        setRunning(null);
      }
    },
    [addBatch, convex, say, setStatus, toServer, token],
  );

  const pick = async () => {
    setError(null);
    const src = await window.echo.mailFiles.pickImport();
    if (!src) return;
    if ("error" in src) return setError(src.error);
    const imp = await start({ sessionToken: token, name: src.name, format: src.format, size: src.size, fingerprint: src.fingerprint, placeIn });
    if (imp.offset > 0) say(`Picking up ${src.name} where it stopped`);
    void run(src, imp);
  };
  const resume = async (i: ImportRow) => {
    const src = await window.echo.mailFiles.reopenImport(i.fingerprint);
    if (!src) return setError(`Can't find ${i.name} unchanged on this computer. Pick it again to continue where it stopped.`);
    const imp = await start({ sessionToken: token, name: i.name, format: i.format, size: i.size, fingerprint: i.fingerprint, placeIn: i.placeIn });
    void run(src, imp);
  };

  // An import left "running" by a quit app is really paused.
  const shown = imports.map((i) => (i.status === "running" && running?.id !== i.id ? { ...i, status: "paused" as const } : i));
  const pct = running ? Math.min(100, Math.round((running.offset / Math.max(1, running.size)) * 100)) : 0;
  return (
    <section className="mb-7">
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Import mail</h2>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">
        An .mbox file (from a takeout or another app) or .eml files. Read on this computer, uploaded in batches. Duplicates are skipped by Message-ID, threads are rebuilt, labels kept. No Resend quota is used.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void pick()} disabled={!!running}>
          Choose files…
        </Button>
        <span className="text-[12px] text-ink-soft">Mail with no folder info goes to</span>
        <div className="seg">
          <button aria-selected={placeIn === "archive"} onClick={() => setPlaceIn("archive")}>
            Done
          </button>
          <button aria-selected={placeIn === "inbox"} onClick={() => setPlaceIn("inbox")}>
            Inbox
          </button>
        </div>
      </div>
      {running && (
        <div className="card mt-3 flex items-center gap-3 px-3.5 py-3">
          <span className="spinner" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[12.5px]">Importing… {pct}%</span>
            <div className="h-1 rounded bg-lift">
              <div className="h-1 rounded bg-ink transition-[width]" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <Button className="s" onClick={() => (stop.current = true)}>
            Pause
          </Button>
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
      {shown.map((i) => (
        <Row
          key={i.id}
          title={i.name}
          note={`${i.status === "done" ? "Done" : i.status === "failed" ? `Stopped: ${i.error ?? "error"}` : i.status === "paused" ? `Paused at ${Math.round((i.offset / Math.max(1, i.format === "mbox" ? i.size : 1)) * 100)}%` : "Running"} · ${plural(i.imported, "message")} imported${i.duplicates ? ` · ${i.duplicates} already here` : ""}${i.failed ? ` · ${i.failed} unreadable` : ""} · ${i.format === "mbox" ? fileSize(i.size) : "eml"} · ${ago(i.updatedAt)}`}
        >
          {(i.status === "paused" || i.status === "failed") && !running && (
            <Button className="s" onClick={() => void resume(i)}>
              Resume
            </Button>
          )}
          {i.status !== "running" && (
            <Button className="s ghost" onClick={() => void remove({ sessionToken: token, importId: i.id })}>
              Clear
            </Button>
          )}
        </Row>
      ))}
    </section>
  );
}

// ---------------- export ----------------

function ExportMail() {
  const { token, say } = useMail();
  const page = useAction(api.exportActions.page);
  const [format, setFormat] = useState<"mbox" | "zip">("mbox");
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  const go = async () => {
    setError(null);
    setDone(null);
    const h = await window.echo.mailFiles.beginExport(format);
    if (!h) return;
    stop.current = false;
    let cursor: string | null = null;
    let size = 15;
    let written = 0;
    setProgress(0);
    try {
      for (;;) {
        if (stop.current) throw new Error("Stopped. The file has everything up to here.");
        let r;
        try {
          r = await page({ sessionToken: token, cursor, size });
        } catch (e) {
          // A page with very large messages: ask for fewer at a time.
          if (size > 1) {
            size = Math.max(1, Math.floor(size / 3));
            continue;
          }
          throw e;
        }
        if (!r.ok) throw new Error(r.error);
        const w = await window.echo.mailFiles.writeExport(h.handle, r.items);
        if (!w.ok) throw new Error(w.error ?? "Writing failed.");
        written += w.written;
        setProgress(written);
        if (r.done) break;
        cursor = r.cursor;
        size = Math.min(15, size + 2);
      }
      const f = await window.echo.mailFiles.finishExport(h.handle, false);
      setDone(f.path ?? h.path);
      say(`Exported ${plural(written, "message")}`);
    } catch (e) {
      await window.echo.mailFiles.finishExport(h.handle, false);
      setError(errorText(e));
    } finally {
      setProgress(null);
    }
  };
  return (
    <section className="mb-7">
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Export everything</h2>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">Every message with its attachments, folder, read state and labels (as X-Keywords). Any mail app can open it, and EchoMail can import it again.</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="seg">
          <button aria-selected={format === "mbox"} onClick={() => setFormat("mbox")}>
            One .mbox file
          </button>
          <button aria-selected={format === "zip"} onClick={() => setFormat("zip")}>
            .eml files in a zip
          </button>
        </div>
        {progress === null ? (
          <Button onClick={() => void go()}>Export…</Button>
        ) : (
          <>
            <span className="spinner" aria-hidden />
            <span className="mono">{plural(progress, "message")}</span>
            <Button className="s ghost" onClick={() => (stop.current = true)}>
              Stop
            </Button>
          </>
        )}
      </div>
      {done && (
        <div className="mt-3 flex items-center gap-3 text-[12.5px]">
          <span className="mono d2 min-w-0 flex-1 truncate">{done}</span>
          <Button className="s" onClick={() => window.echo.mailFiles.showInFolder(done)}>
            Show in folder
          </Button>
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>
    </section>
  );
}

// ---------------- delete ----------------

function DeleteAccount() {
  const { state, signOut } = useSession();
  const { token } = useMail();
  const me = state.status === "signedIn" ? state.me : undefined;
  const del = useAction(api.account.deleteAccount);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) (setPassword(""), setCode(""), setConfirm(""), setError(null));
  }, [open]);
  return (
    <section>
      <h2 className="m-0 mb-1 text-[13px] font-semibold">Delete account</h2>
      <p className="m-0 mb-3 text-[12px] text-ink-soft">
        Removes all mail, files, contacts, lists and settings from EchoMail, deletes EchoMail's webhook from your Resend account and forgets your Resend credentials. Your Resend account and domains stay. This can't be undone, so export first.
      </p>
      {!open ? (
        <Button onClick={() => setOpen(true)}>Delete account…</Button>
      ) : (
        <form
          className="card flex flex-col gap-3 border-dashed p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              const r = await del({ sessionToken: token, password, code: code || undefined, confirm });
              if (!r.ok) return setError(r.error);
              await window.echo.session.clear();
              await signOut();
            } catch (err) {
              setError(errorText(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Password" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          {me?.twoFactor && <Field label="Code from your authenticator app" mono value={code} onChange={(e) => setCode(e.target.value)} />}
          <Field label={`Type ${me?.username ?? "your username"} to confirm`} mono value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <ErrorNote>{error}</ErrorNote>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" busy={busy} disabled={!password || confirm.trim().toLowerCase() !== me?.username}>
              Delete everything
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Keep my account
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

export function DataSection() {
  return (
    <>
      <ImportMail />
      <ExportMail />
      <DeleteAccount />
    </>
  );
}
