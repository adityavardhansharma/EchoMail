// Files: every attachment in one place. Find it by name, sender or type, open or save it without finding the email first.
import { useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { useQuery } from "convex-helpers/react/cache";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { familyOf } from "../../../../convex/lib/fileLibrary";
import { fileSize, fileTag, longTime, plural, shortTime, who } from "../lib/format";
import { useKeys } from "../lib/keys";
import { useMail } from "../lib/mail";
import { Button, Kbd } from "../ui/kit";
import { EmptyStage, NothingOpen } from "./Empty";

type Data = NonNullable<FunctionReturnType<typeof api.library.list>>;
type File = Data["files"][number];

const KINDS: { key: string; label: string }[] = [
  { key: "all", label: "All" },
  { key: "document", label: "Documents" },
  { key: "sheet", label: "Sheets" },
  { key: "slides", label: "Slides" },
  { key: "image", label: "Images" },
  { key: "archive", label: "Archives" },
  { key: "other", label: "Other" },
];

function useFileActions() {
  const { token, say } = useMail();
  const sign = useAction(api.files.signedUrls);
  const url = async (f: File, download: boolean) => {
    const r = await sign({ sessionToken: token, attachmentIds: [f.id], download });
    if (!r.ok) {
      say(r.error);
      return null;
    }
    return r.urls[f.id] ?? null;
  };
  return {
    open: async (f: File) => {
      const u = await url(f, false);
      if (u) window.echo.openExternal(u);
    },
    save: async (f: File) => {
      const u = await url(f, true);
      if (!u) return;
      const r = await window.echo.files.saveAs(u, f.filename);
      if (r.ok) say(r.path ? `Saved to ${r.path}` : "Saved");
      else if (r.error) say(r.error);
    },
    url,
  };
}

function FileRowView({ f, on, onClick }: { f: File; on: boolean; onClick: () => void }) {
  return (
    <button id={`f-${f.id}`} role="option" aria-selected={on} className={`r file ${on ? "sel" : ""} ${f.superseded ? "old" : ""}`} onClick={onClick}>
      <span className="tg x ft mono">{fileTag(f.filename, f.contentType)}</span>
      <div className="a">
        <span className="f">{f.filename}</span>
        {f.copies > 1 && <span className="mono d3">×{f.copies}</span>}
        {f.superseded ? <span className="tg h">older version</span> : f.versions > 1 ? <span className="tg">latest of {f.versions}</span> : null}
        <span className="mono d3 t">{fileSize(f.size)}</span>
      </div>
      <div className="b">
        <span className="d2">{f.direction === "out" ? "You sent" : who(f.from)}</span>
        <span className="d3">
          {" "}
          · {f.subject} · {shortTime(f.date)}
        </span>
      </div>
    </button>
  );
}

export type FilesActions = { onOpenThread: (id: Id<"threads">) => void };

export function FilesScreen({ actions }: { actions: FilesActions }) {
  const { token } = useMail();
  const data = useQuery(api.library.list, { sessionToken: token });
  const act = useFileActions();
  const [kind, setKind] = useState("all");
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.files ?? []).filter(
      (f) =>
        (kind === "all" || f.kind === kind) &&
        words.every((w) => f.filename.toLowerCase().includes(w) || f.from.address.includes(w) || (f.from.name ?? "").toLowerCase().includes(w) || f.subject.toLowerCase().includes(w)),
    );
  }, [data, kind, q]);
  const cur = Math.min(cursor, Math.max(0, rows.length - 1));
  const f = rows[cur];
  useEffect(() => setCursor(0), [kind, q]);
  useEffect(() => {
    if (f) document.getElementById(`f-${f.id}`)?.scrollIntoView({ block: "nearest" });
  }, [f]);
  const family = useMemo(() => (f && f.versions > 1 ? (data?.files ?? []).filter((x) => familyOf(x.filename) === familyOf(f.filename)) : []), [data, f]);

  useKeys({
    j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    Enter: () => f && void act.open(f),
    s: () => f && void act.save(f),
    t: () => f && actions.onOpenThread(f.threadId),
    "/": () => input.current?.focus(),
    ...Object.fromEntries(KINDS.map((k, i) => [String(i + 1), () => setKind(k.key)])),
  });

  if (data === undefined) return <div className="pane" aria-busy />;
  if (data === null || data.files.length === 0)
    return <EmptyStage shape="square" title="No files yet" text="Every attachment you receive or send collects here, so you can find it without hunting for the email it came in." />;

  return (
    <div className="panes">
      <div className="pane list files-list">
        <div className="ph h-[56px]">
          <span className="mono d3 text-[15px]">/</span>
          <input
            ref={input}
            className="min-w-0 flex-1 border-0 bg-transparent text-[15px] font-semibold text-ink outline-none"
            value={q}
            placeholder="File name, sender or subject"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") (e.preventDefault(), q ? setQ("") : (e.target as HTMLInputElement).blur());
              else if (e.key === "ArrowDown" || e.key === "Enter") (e.preventDefault(), (e.target as HTMLInputElement).blur());
            }}
            aria-label="Find a file"
          />
          <span className="mono d3">{rows.length}</span>
        </div>
        <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          {KINDS.filter((k) => k.key === "all" || data.counts[k.key]).map((k) => (
            <button key={k.key} className={`tg ${kind === k.key ? "x" : ""}`} onClick={() => setKind(k.key)}>
              {k.label}
              <span className="mono d3">{data.counts[k.key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="scroll pt-1.5" role="listbox" aria-label="Files">
          {rows.map((x, i) => (
            <FileRowView key={x.id} f={x} on={i === cur} onClick={() => setCursor(i)} />
          ))}
          {!rows.length && <div className="p-6 d3">No files match. Try part of the name or the sender.</div>}
          {data.clutter > 0 && (
            <div className="px-5 py-4 text-[12px] text-ink-faint">
              {plural(data.clutter, "signature logo or spacer image", "signature logos and spacer images")} left out.
            </div>
          )}
        </div>
      </div>
      {f ? (
        <div className="pane">
          <div className="scroll">
            <div className="contact-page">
              <div className="file-tile">
                <span className="mono">{fileTag(f.filename, f.contentType)}</span>
              </div>
              <h1 className="m-0 mt-5 text-[24px] leading-[30px] font-semibold tracking-[-0.03em] break-all" data-selectable>
                {f.filename}
              </h1>
              <p className="m-0 mt-1.5 text-[13px] text-ink-soft">
                {fileSize(f.size)} · {f.direction === "out" ? "you sent it" : `from ${who(f.from)}`} · {longTime(f.date)}
              </p>
              {f.superseded && (
                <p className="file-note act">
                  A newer version of this file is in your mail. <button className="link" onClick={() => setCursor(rows.findIndex((x) => x.id === family[0]?.id))}>Go to {family[0]?.filename}</button>
                </p>
              )}
              <div className="mt-5 flex flex-wrap gap-2">
                <Button variant="primary" keys={["↵"]} onClick={() => void act.open(f)}>
                  Open
                </Button>
                <Button keys={["S"]} onClick={() => void act.save(f)}>
                  Save…
                </Button>
                <Button variant="ghost" keys={["T"]} onClick={() => actions.onOpenThread(f.threadId)}>
                  Show the email
                </Button>
              </div>
              <div className="mt-6 mb-2 text-[12px] font-medium">Came in</div>
              <button className="contact-mail" onClick={() => actions.onOpenThread(f.threadId)}>
                <span className="truncate font-medium">{f.subject}</span>
                <span className="d3 truncate">{f.direction === "out" ? "sent by you" : `${who(f.from)} · ${f.from.address}`}</span>
                <span className="mono d3">{shortTime(f.date)}</span>
              </button>
              {f.copies > 1 && <p className="d3 mt-2 text-[12px]">The same file arrived {f.copies} times. It shows once here.</p>}
              {family.length > 1 && (
                <>
                  <div className="mt-6 mb-2 text-[12px] font-medium">All versions</div>
                  {family.map((x, i) => (
                    <button key={x.id} className={`contact-mail ${x.id === f.id ? "cur" : ""}`} onClick={() => setCursor(rows.findIndex((r) => r.id === x.id))}>
                      <span className="truncate">{x.filename}</span>
                      <span className="d3 truncate">
                        {i === 0 ? "newest · " : ""}
                        {fileSize(x.size)} · {who(x.from)}
                      </span>
                      <span className="mono d3">{shortTime(x.date)}</span>
                    </button>
                  ))}
                </>
              )}
              <p className="d3 mt-6 text-[12px]">
                <Kbd keys={["/"]} /> find · <Kbd keys={["1"]} />…<Kbd keys={["7"]} /> type · <Kbd keys={["S"]} /> save · <Kbd keys={["T"]} /> show the email
              </p>
            </div>
          </div>
        </div>
      ) : (
        <NothingOpen text="Pick a file" />
      )}
    </div>
  );
}
