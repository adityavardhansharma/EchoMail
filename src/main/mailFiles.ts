// Import (.mbox / .eml) and export (.mbox / .eml zip), done on this machine.
// Import streams the file in chunks and parses it here; the renderer uploads files and messages in batches.
// Export downloads each message's files from short-lived storage links and writes the archive locally.
// The renderer never passes file paths: only handles for files the person picked in a dialog.
import { app, dialog, shell, type BrowserWindow } from "electron";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { buildEml, emlName, mboxEntry, parseEml, splitMbox } from "../../convex/lib/mime";
import type { ExportItemWire, ImportChunk, ImportSource, ImportedWire } from "../shared/ipc";
import { fetchBytes } from "./files";

// ---------------- import ----------------

type Base = { kind: "mbox"; path: string; size: number; name: string } | { kind: "eml"; paths: string[]; size: number; name: string };
type Source = Base & { fingerprint: string };

const sourcesFile = () => join(app.getPath("userData"), "import-sources.json");
const sources = new Map<string, Source>();

function loadSources() {
  if (sources.size) return;
  try {
    for (const [k, s] of Object.entries(JSON.parse(readFileSync(sourcesFile(), "utf8")) as Record<string, Source>)) sources.set(k, s);
  } catch {
    /* none yet */
  }
}
function saveSources() {
  // Paths stay on this machine; Convex only ever sees the fingerprint.
  writeFileSync(sourcesFile(), JSON.stringify(Object.fromEntries([...sources].slice(-20))), { mode: 0o600 });
}

function headHash(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(65_536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return createHash("sha256").update(buf.subarray(0, n)).digest("hex").slice(0, 16);
  } finally {
    closeSync(fd);
  }
}

function fingerprintOf(s: Base): string {
  if (s.kind === "mbox") {
    const st = statSync(s.path);
    return `mbox:${st.size}:${Math.floor(st.mtimeMs)}:${headHash(s.path)}`;
  }
  const h = createHash("sha256");
  for (const p of [...s.paths].sort()) h.update(`${p}:${statSync(p).size}\n`);
  return `eml:${s.paths.length}:${h.digest("hex").slice(0, 24)}`;
}

const wire = (handle: string, s: Source): ImportSource => ({ handle, name: s.name, format: s.kind, size: s.size, fingerprint: s.fingerprint, count: s.kind === "eml" ? s.paths.length : null });

export async function pickImport(win: BrowserWindow | null): Promise<ImportSource | null> {
  const opts: Electron.OpenDialogOptions = {
    title: "Import mail",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "Mail archives", extensions: ["mbox", "mbx", "eml"] },
      { name: "All files", extensions: ["*"] },
    ],
  };
  const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (pick.canceled || !pick.filePaths.length) return null;
  const emls = pick.filePaths.filter((p) => /\.eml$/i.test(p));
  let base: Base;
  if (emls.length === pick.filePaths.length) {
    base = { kind: "eml", paths: emls, size: emls.reduce((n, p) => n + statSync(p).size, 0), name: emls.length === 1 ? basename(emls[0]) : `${emls.length} .eml files` };
  } else {
    if (pick.filePaths.length > 1) throw new Error("Pick one .mbox file, or any number of .eml files.");
    const path = pick.filePaths[0];
    base = { kind: "mbox", path, size: statSync(path).size, name: basename(path) };
  }
  const s = { ...base, fingerprint: fingerprintOf(base) } as Source;
  loadSources();
  const handle = randomBytes(9).toString("hex");
  sources.set(handle, s);
  saveSources();
  return wire(handle, s);
}

/** Finds a previously picked file again (to resume after a restart), if it's still there and unchanged. */
export function reopenImport(fingerprint: string): ImportSource | null {
  loadSources();
  for (const [handle, s] of sources) {
    if (s.fingerprint !== fingerprint) continue;
    try {
      const paths = s.kind === "mbox" ? [s.path] : s.paths;
      if (!paths.every((p) => existsSync(p))) return null;
      return fingerprintOf(s) === fingerprint ? wire(handle, s) : null;
    } catch {
      return null;
    }
  }
  return null;
}

const CHUNK = 8 * 1024 * 1024;
const MAX_CHUNK = 96 * 1024 * 1024;
/** Keeps one IPC reply around a few MB of attachments (base64). */
const BATCH_BYTES = 12 * 1024 * 1024;

function toWire(bin: string): ImportedWire {
  const m = parseEml(bin);
  return { ...m, unread: m.unread ?? undefined };
}

export function readImport(handle: string, offset: number, max: number): ImportChunk {
  loadSources();
  const s = sources.get(handle);
  if (!s) return { ok: false, error: "Pick the file again." };
  const messages: ImportedWire[] = [];
  let failed = 0;
  if (s.kind === "eml") {
    let i = offset;
    let bytes = 0;
    while (i < s.paths.length && messages.length < max && bytes < BATCH_BYTES) {
      try {
        const buf = readFileSync(s.paths[i]);
        bytes += buf.length;
        messages.push(toWire(buf.toString("latin1")));
      } catch {
        failed++;
      }
      i++;
    }
    return { ok: true, messages, failed, nextOffset: i, done: i >= s.paths.length };
  }
  const fd = openSync(s.path, "r");
  try {
    const size = fstatSync(fd).size;
    let want = CHUNK;
    for (;;) {
      const len = Math.min(want, size - offset);
      const buf = Buffer.alloc(Math.max(0, len));
      const n = len > 0 ? readSync(fd, buf, 0, len, offset) : 0;
      const atEof = offset + n >= size;
      const { messages: raws, consumed } = splitMbox(buf.subarray(0, n).toString("latin1"), atEof);
      if (!raws.length && !atEof && want < MAX_CHUNK) {
        want *= 2; // one very large message: read more
        continue;
      }
      if (!raws.length && !atEof) return { ok: false, error: "A message in this file is larger than 96 MB." };
      // Take whole messages up to `max` and the byte budget; resume exactly after the last one taken.
      let used = 0;
      let bytes = 0;
      let taken = 0;
      const text = buf.subarray(0, n).toString("latin1");
      const starts: number[] = [];
      const re = /(^|\n)From /g;
      let mm: RegExpExecArray | null;
      while ((mm = re.exec(text))) starts.push(mm.index + mm[1].length);
      for (let k = 0; k < raws.length; k++) {
        if (taken >= max || (taken > 0 && bytes + raws[k].length > BATCH_BYTES)) break;
        try {
          messages.push(toWire(raws[k]));
        } catch {
          failed++;
        }
        bytes += raws[k].length;
        taken++;
        used = k + 1 < starts.length ? starts[k + 1] : consumed;
      }
      if (taken === raws.length) used = consumed;
      const nextOffset = offset + used;
      return { ok: true, messages, failed, nextOffset, done: nextOffset >= size };
    }
  } finally {
    closeSync(fd);
  }
}

// ---------------- export ----------------

type Writer = { fd: number; path: string; format: "mbox" | "zip"; offset: number; entries: { name: Buffer; crc: number; size: number; offset: number; time: number; date: number }[]; n: number };
const writers = new Map<string, Writer>();

export async function beginExport(win: BrowserWindow | null, format: "mbox" | "zip"): Promise<{ handle: string; path: string } | null> {
  const name = `EchoMail export ${new Date().toISOString().slice(0, 10)}.${format}`;
  const opts = { defaultPath: join(app.getPath("downloads"), name), filters: [format === "mbox" ? { name: "Mailbox", extensions: ["mbox"] } : { name: "Zip of .eml files", extensions: ["zip"] }] };
  const pick = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (pick.canceled || !pick.filePath) return null;
  const handle = randomBytes(9).toString("hex");
  writers.set(handle, { fd: openSync(pick.filePath, "w"), path: pick.filePath, format, offset: 0, entries: [], n: 0 });
  return { handle, path: pick.filePath };
}

let crcTable: Uint32Array | null = null;
function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(ms: number) {
  const d = new Date(ms);
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

function put(w: Writer, b: Buffer) {
  writeSync(w.fd, b);
  w.offset += b.length;
}

/** Stored (uncompressed) zip entry: mail is mostly base64 already, so compression buys little. */
function zipEntry(w: Writer, name: string, data: Buffer, ms: number) {
  if (w.offset + data.length > 0xfffff000) throw new Error("This export is over 4 GB. Export as .mbox instead.");
  const nb = Buffer.from(name, "utf8");
  const crc = crc32(data);
  const { time, date } = dosTime(ms);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(0x0800, 6); // UTF-8 names
  h.writeUInt16LE(0, 8);
  h.writeUInt16LE(time, 10);
  h.writeUInt16LE(date, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(data.length, 18);
  h.writeUInt32LE(data.length, 22);
  h.writeUInt16LE(nb.length, 26);
  h.writeUInt16LE(0, 28);
  w.entries.push({ name: nb, crc, size: data.length, offset: w.offset, time, date });
  put(w, h);
  put(w, nb);
  put(w, data);
}

function zipFinish(w: Writer) {
  const start = w.offset;
  for (const e of w.entries) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.size, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(e.name.length, 28);
    c.writeUInt32LE(e.offset, 42);
    put(w, c);
    put(w, e.name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(0xffff, w.entries.length), 8);
  end.writeUInt16LE(Math.min(0xffff, w.entries.length), 10);
  end.writeUInt32LE(w.offset - start, 12);
  end.writeUInt32LE(start, 16);
  put(w, end);
}

export async function writeExport(handle: string, items: ExportItemWire[]): Promise<{ ok: boolean; written: number; error?: string }> {
  const w = writers.get(handle);
  if (!w) return { ok: false, written: 0, error: "The export was closed." };
  let written = 0;
  try {
    for (const it of items) {
      const html = it.htmlUrl ? (await fetchBytes(it.htmlUrl)).toString("utf8") : it.html;
      const attachments = [];
      for (const a of it.attachments) {
        try {
          attachments.push({ filename: a.filename, contentType: a.contentType, contentId: a.contentId, inline: a.inline, base64: (await fetchBytes(a.url)).toString("base64") });
        } catch {
          /* a file missing from storage: the message is still exported */
        }
      }
      const eml = buildEml(
        { from: it.from, to: it.to, cc: it.cc, bcc: it.bcc, replyTo: it.replyTo, subject: it.subject, date: it.date, messageId: it.messageId, inReplyTo: it.inReplyTo, references: it.references, text: it.text, html, attachments, extraHeaders: it.keywords.length ? { "X-Keywords": it.keywords.join(", ") } : {} },
        randomBytes(6).toString("hex"),
      );
      w.n++;
      if (w.format === "mbox") put(w, Buffer.from(mboxEntry(eml, it.from.address, it.date), "utf8"));
      else zipEntry(w, emlName(it, w.n), Buffer.from(eml, "utf8"), it.date);
      written++;
    }
    return { ok: true, written };
  } catch (e) {
    return { ok: false, written, error: e instanceof Error ? e.message : "Writing the export failed." };
  }
}

export function finishExport(handle: string, cancel: boolean): { ok: boolean; path?: string } {
  const w = writers.get(handle);
  if (!w) return { ok: false };
  writers.delete(handle);
  try {
    if (!cancel && w.format === "zip") zipFinish(w);
  } finally {
    closeSync(w.fd);
  }
  lastFinished.add(w.path);
  return { ok: true, path: w.path };
}

const lastFinished = new Set<string>();
/** Only exports this process wrote can be revealed. */
export function showInFolder(path: string) {
  if (lastFinished.has(path)) shell.showItemInFolder(path);
}

