// Golden outputs from the TypeScript implementation, for the Go port's parity tests.
// Run from helper/internal/mailfiles under Electron-as-node with TZ=America/New_York:
//   esbuild ../../../convex/lib/mime.ts --bundle --platform=node --format=cjs --outfile=$TMP/mime.cjs
//   TZ=America/New_York ELECTRON_RUN_AS_NODE=1 electron testdata/gen/goldens.cjs $TMP/mime.cjs
// readImport/fingerprintOf below are copied from src/main/mailFiles.ts (minus Electron), with the window and
// batch sizes as parameters so scaled-down runs can exercise the doubling and the error path.
const fs = require("fs"), path = require("path"), zlib = require("zlib"), os = require("os");
const { createHash } = require("crypto");
const mime = require(path.resolve(process.argv[2]));
const { parseEml, splitMbox, buildEml, mboxEntry, emlName, bytesToBinary } = mime;
const OUT = "testdata/golden";
fs.mkdirSync(OUT, { recursive: true });

const BIG = 4096;
function squash(v) {
  if (typeof v === "string") return v.length > BIG ? `sha256:${createHash("sha256").update(v, "utf8").digest("hex")}:${v.length}` : v;
  if (Array.isArray(v)) return v.map(squash);
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = squash(x); return o; }
  return v;
}
const save = (name, v) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(squash(v), null, 1));

function toWire(bin) { const m = parseEml(bin); return { ...m, unread: m.unread ?? undefined }; }

function readImport(s, offset, max, CHUNK = 8 * 1024 * 1024, MAX_CHUNK = 96 * 1024 * 1024, BATCH_BYTES = 12 * 1024 * 1024) {
  const messages = []; let failed = 0;
  if (s.kind === "eml") {
    let i = offset, bytes = 0;
    while (i < s.paths.length && messages.length < max && bytes < BATCH_BYTES) {
      try { const buf = fs.readFileSync(s.paths[i]); bytes += buf.length; messages.push(toWire(buf.toString("latin1"))); } catch { failed++; }
      i++;
    }
    return { ok: true, messages, failed, nextOffset: i, done: i >= s.paths.length };
  }
  const fd = fs.openSync(s.path, "r");
  try {
    const size = fs.fstatSync(fd).size; let want = CHUNK;
    for (;;) {
      const len = Math.min(want, size - offset);
      const buf = Buffer.alloc(Math.max(0, len));
      const n = len > 0 ? fs.readSync(fd, buf, 0, len, offset) : 0;
      const atEof = offset + n >= size;
      const { messages: raws, consumed } = splitMbox(buf.subarray(0, n).toString("latin1"), atEof);
      if (!raws.length && !atEof && want < MAX_CHUNK) { want *= 2; continue; }
      if (!raws.length && !atEof) return { ok: false, error: "A message in this file is larger than 96 MB." };
      let used = 0, bytes = 0, taken = 0;
      const text = buf.subarray(0, n).toString("latin1");
      const starts = []; const re = /(^|\n)From /g; let mm;
      while ((mm = re.exec(text))) starts.push(mm.index + mm[1].length);
      for (let k = 0; k < raws.length; k++) {
        if (taken >= max || (taken > 0 && bytes + raws[k].length > BATCH_BYTES)) break;
        try { messages.push(toWire(raws[k])); } catch { failed++; }
        bytes += raws[k].length; taken++;
        used = k + 1 < starts.length ? starts[k + 1] : consumed;
      }
      if (taken === raws.length) used = consumed;
      const nextOffset = offset + used;
      return { ok: true, messages, failed, nextOffset, done: nextOffset >= size };
    }
  } finally { fs.closeSync(fd); }
}
function readAll(s, max, ...lim) {
  const chunks = []; let offset = 0;
  for (let guard = 0; guard < 10000; guard++) {
    const c = readImport(s, offset, max, ...lim); chunks.push(c);
    if (!c.ok || c.done) break; offset = c.nextOffset;
  }
  return chunks;
}

// ---- .eml parse goldens
const corpus = "testdata/corpus";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mailfiles-"));
fs.writeFileSync(path.join(tmp, "big.mbox"), zlib.gunzipSync(fs.readFileSync(path.join(corpus, "big.mbox.gz"))));
const emls = fs.readdirSync(corpus).filter((f) => f.endsWith(".eml")).sort();
const parsed = {};
for (const f of emls) parsed[f] = toWire(fs.readFileSync(path.join(corpus, f)).toString("latin1"));
save("eml.json", parsed);
// the .eml importer: batches of files
save("eml-import.json", { max2: readAll({ kind: "eml", paths: emls.map((f) => path.join(corpus, f)) }, 2).map((c) => ({ ...c, messages: c.messages.map((m) => m.subject) })), paths: emls.map((f) => path.join(corpus, f)) });

// ---- mbox goldens
const mboxes = { basic: path.join(corpus, "basic.mbox"), noeol: path.join(corpus, "noeol.mbox"), empty: path.join(corpus, "empty.mbox"), nofrom: path.join(corpus, "nofrom.mbox"), many: path.join(corpus, "many.mbox"), big: path.join(tmp, "big.mbox") };
const mb = {};
for (const [k, p] of Object.entries(mboxes)) {
  for (const max of [1, 40, 200]) mb[`${k}/max${max}`] = readAll({ kind: "mbox", path: p }, max);
  // scaled-down window/batch: 64-byte window doubling to 1024, 96-byte batch
  mb[`${k}/scaled`] = readAll({ kind: "mbox", path: p }, 40, 64, 768, 96);
}
mb["big/mid"] = [readImport({ kind: "mbox", path: mboxes.big }, 34003432 + 5, 40)];
save("mbox.json", mb);

// ---- fingerprints (mtime pinned)
const pin = 1700000000.123456;
const fp = [];
for (const f of ["basic.mbox", "many.mbox", "empty.mbox"]) {
  const p = path.join(tmp, f); fs.copyFileSync(path.join(corpus, f), p); fs.utimesSync(p, pin, pin);
  const st = fs.statSync(p);
  const fd = fs.openSync(p, "r"); const buf = Buffer.alloc(65536); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
  fp.push({ file: f, fingerprint: `mbox:${st.size}:${Math.floor(st.mtimeMs)}:${createHash("sha256").update(buf.subarray(0, n)).digest("hex").slice(0, 16)}` });
}
{
  const p = path.join(tmp, "big.mbox"); fs.utimesSync(p, pin, pin); const st = fs.statSync(p);
  const fd = fs.openSync(p, "r"); const buf = Buffer.alloc(65536); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
  fp.push({ file: "big.mbox", fingerprint: `mbox:${st.size}:${Math.floor(st.mtimeMs)}:${createHash("sha256").update(buf.subarray(0, n)).digest("hex").slice(0, 16)}` });
}
const emlSets = [emls.slice(0, 1), emls.slice(3, 9), [...emls].reverse()].map((set) => set.map((f) => path.join(corpus, f)));
for (const paths of emlSets) {
  const h = createHash("sha256");
  for (const p of [...paths].sort()) h.update(`${p}:${fs.statSync(p).size}\n`);
  fp.push({ paths, fingerprint: `eml:${paths.length}:${h.digest("hex").slice(0, 24)}` });
}
save("fingerprints.json", fp);

// ---- export goldens
const att = (name, ct, bytes, extra = {}) => ({ filename: name, contentType: ct, inline: false, data: Buffer.from(bytes).toString("base64"), ...extra });
const items = [
  { from: { name: "Zoë", address: "zoe@x.test" }, to: [{ address: "a@y.test" }], cc: [], bcc: [], replyTo: [], subject: "Grüße", date: Date.UTC(2026, 0, 2, 3, 4, 5), messageId: "<m1@x.test>", references: ["<r@x.test>"], text: "Hallo ✓", html: "<b>Hallo ✓</b>", attachments: [att("a.txt", "text/plain", "hi there")], keywords: ["Inbox", "Unread"] },
  { from: { name: "Last, First", address: "lf@x.test" }, to: [{ name: "A \"q\" B", address: "a@y.test" }, { name: "Ünï", address: "u@y.test" }], cc: [{ address: "c@y.test" }], bcc: [{ address: "b@y.test" }], replyTo: [{ name: "R", address: "r@y.test" }], subject: "Plain subject", date: Date.UTC(1999, 11, 31, 23, 59, 59), messageId: "<m2@x.test>", inReplyTo: "<p@x.test>", references: [], text: "", html: null, attachments: [], keywords: [] },
  { from: { address: "" }, to: [], cc: [], bcc: [], replyTo: [], subject: "", date: Date.UTC(2026, 5, 1), messageId: "<m3@x.test>", references: ["<a@x>", "<b@x>"], text: "From here\r\nFrom there\n>From quoted\r\nline", html: null, attachments: [att("ré\"sumé.pdf", "application/pdf", Array.from({ length: 5000 }, (_, i) => i & 255)), att("logo.png", "image/png", [1, 2, 3], { inline: true, contentId: "logo@x" }), att("empty.bin", "application/octet-stream", [])], keywords: ["Archived", "Opened", "Starred", "Q4, plans"] },
  { from: { name: "x", address: "x@x.test" }, to: [{ address: "t@x.test" }], cc: [], bcc: [], replyTo: [], subject: "Long text 𝐀𝐁 " + "lorem ipsum ".repeat(10) + "!!", date: 1700000000123, messageId: "<m4@x.test>", references: [], text: "x".repeat(200) + "\n" + "ü".repeat(100), html: "<p>" + "y".repeat(500) + "</p>", attachments: [att("big.bin", "application/octet-stream", Array.from({ length: 70000 }, (_, i) => (i * 7) & 255))], keywords: ["Inbox"] },
  { from: { name: "Ann", address: "ann@x.test" }, to: [{ address: "t@x.test" }], cc: [], bcc: [], replyTo: [], subject: "   ", date: -86400000 * 400, messageId: "<m5@x.test>", references: [], text: "only text", html: "", attachments: [], keywords: [] },
];
const exp = items.map((it, i) => {
  const attachments = it.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, contentId: a.contentId, inline: a.inline, base64: a.data }));
  const seed = `seed${i}`;
  const eml = buildEml({ from: it.from, to: it.to, cc: it.cc, bcc: it.bcc, replyTo: it.replyTo, subject: it.subject, date: it.date, messageId: it.messageId, inReplyTo: it.inReplyTo, references: it.references, text: it.text, html: it.html, attachments, extraHeaders: it.keywords.length ? { "X-Keywords": it.keywords.join(", ") } : {} }, seed);
  return { item: it, seed, eml, mbox: mboxEntry(eml, it.from.address, it.date), name: emlName(it, i + 1) };
});
fs.writeFileSync(path.join(OUT, "export.json"), JSON.stringify(exp, null, 1));
console.log("emls", emls.length, "mbox cases", Object.keys(mb).length);
fs.rmSync(tmp, { recursive: true });
