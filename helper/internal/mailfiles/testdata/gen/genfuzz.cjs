// Random messages built from tricky fragments, parsed by the TS parseEml (Electron-as-node, TZ=America/New_York).
//   TZ=America/New_York ELECTRON_RUN_AS_NODE=1 electron testdata/gen/genfuzz.cjs $TMP/mime.cjs
const fs = require("fs"), path = require("path");
const { parseEml } = require(path.resolve(process.argv[2]));
let seed = 99;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const pick = (a) => a[rnd(a.length)];
const enc = (s, cs) => Buffer.from(s, cs === "utf-8" ? "utf8" : "latin1");
const words = ["hello", "Grüße", "日本", "😀", "a,b", "\"q\"", "x;y", "<z>", "(c)", " ", "\t", "=?", "?=", "_", "=41", " ", " ", "Σ", "İ"];
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const ew = () => pick([
  () => `=?utf-8?B?${b64(pick(words) + pick(words))}?=`,
  () => `=?UTF-8?Q?${pick(["caf=C3=A9", "a_b", "=E2=9C=93", "x=3Fy", "bad=Z1", "_=_"])}?=`,
  () => `=?iso-8859-1?q?${pick(["caf=E9", "=A0nb", "na=EFve"])}?=`,
  () => `=?${pick(["koi8-r", "windows-1251", "shift_jis", "gb2312", "big5", "x-bogus", "utf-16be", "\"utf-8\"", "UTF-8*en"])}?B?${Buffer.from([0xf0 + rnd(10), 0xc1 + rnd(20), 0xa0 + rnd(30), 0x41]).toString("base64")}?=`,
  () => `=?utf-8?B?${b64("x").slice(0, 2 + rnd(3))}?=`,
  () => "=?utf-8?X?nope?=",
])();
const frag = () => pick([() => pick(words), ew, () => " ", () => ew() + pick([" ", "  ", "\t", "\r\n "]) + ew(), () => String.fromCharCode(0x80 + rnd(128))])();
const val = () => Array.from({ length: 1 + rnd(5) }, frag).join(pick(["", " "]));
const addr = () => pick([
  () => `${val()} <${pick(["a", "B.C", "x+y"])}@${pick(["x.test", "EX.TEST", "y"])}>`,
  () => `"${val()}" <q@x.test>`, () => `bare${rnd(9)}@x.test`, () => `mailto:M@X.test`, () => `<only@x.test>`, () => `group: a@x.test, b@x.test;`,
  () => `x@y`, () => `a <b> <c@d.test>`, () => `"unclosed <u@x.test>`, () => `Name <a@b.test> trailing`, () => `${val()}`,
])();
const dates = ["Tue, 03 Nov 2026 10:00:00 +0000", "3 Nov 2026 10:00 EST", "Sun, 08 Mar 2026 02:30:00", "2026-11-03T10:00", "Nov 3 2026 1:00 pm", "Mon, 32 Jan 2026", "12/31/99", "2026-02-30", "Tue 3 Nov 2026 10:00:00 +0000 (Pacific Standard (Time))", "  ", "Fri, 1 Jan 2027 00:00:00 -1200", "Jan 1 2027 00:00:00.5 GMT+01:30", "Thu, 5 Nov 2026 12:00:60 +0000", "2026-11-05T12:00:00.999999999Z", "1 1 1", "Sat Nov 7 10:00:00 PDT 2026"];
const cts = ["text/plain", "text/plain; charset=" + pick(["utf-8", "iso-8859-1", "\"windows-1252\"", "koi8-r", "bogus", "UTF-16"]), "text/html; charset=utf-8", "application/pdf; name=\"" + val() + "\"", "image/png", "", "TEXT/PLAIN; CHARSET=ISO-8859-1", "text/plain; name*=utf-8''%E2%9C%93.txt", "message/rfc822"];
const ctes = ["", "base64", "quoted-printable", "7bit", " Base64 ", "8bit"];
function body(cte) {
  const raw = Buffer.from(Array.from({ length: rnd(60) }, () => pick([65, 10, 13, 61, 0xc3, 0xa9, 0xe9, 32, 70, 62, 0x80 + rnd(128)])));
  if (cte.trim().toLowerCase() === "base64") return Buffer.from(raw.toString("base64").replace(/(.{1,30})/g, "$1\r\n") + pick(["", "==", "!@#", "=x="]), "latin1");
  if (cte === "quoted-printable") return Buffer.from(raw.toString("latin1").replace(/[\x80-\xff=]/g, (c) => "=" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")) + pick(["", "=\r\n", "=\n", "=4", "=zz"]), "latin1");
  return raw;
}
function part(depth) {
  const nl = pick(["\r\n", "\n"]);
  if (depth < 3 && rnd(3) === 0) {
    const b = pick(["b1", "==x.y+z==", "simple", "a(b)c"]);
    const kids = Array.from({ length: 1 + rnd(4) }, () => part(depth + 1));
    const head = `Content-Type: multipart/${pick(["mixed", "alternative", "related"])}; boundary="${b}"${nl}${nl}`;
    const parts = [Buffer.from(head + pick(["", "preamble" + nl])), ...kids.flatMap((k) => [Buffer.from(`${nl}--${b}${pick(["", " ", "\t"])}${nl}`), k]), Buffer.from(`${nl}--${b}--${nl}${pick(["", "epilogue"])}`)];
    return Buffer.concat(parts.slice(0, parts.length - (rnd(6) === 0 ? 1 : 0)));
  }
  const cte = pick(ctes);
  const hs = [];
  hs.push("Content-Type: " + pick(cts));
  if (cte) hs.push("Content-Transfer-Encoding: " + cte);
  if (rnd(3) === 0) hs.push("Content-Disposition: " + pick(["attachment", "inline", "inline; filename=x.txt", "attachment; filename*0*=utf-8''a%C3%A9; filename*1=b.txt", "attachment; filename=\"" + val() + "\""]));
  if (rnd(3) === 0) hs.push("Content-ID: " + pick(["<cid1@x>", "cid2", "< spaced >", "<a/b\\c>"]));
  return Buffer.concat([enc(hs.join(nl) + nl + nl, "latin1"), body(cte)]);
}
const cases = [];
for (let i = 0; i < 1500; i++) {
  const nl = pick(["\r\n", "\n"]);
  const hs = [];
  const add = (k, v) => hs.push(Buffer.concat([Buffer.from(k + ": "), Buffer.from(v, rnd(2) ? "utf8" : "latin1")]));
  if (rnd(4)) add("From", addr());
  if (rnd(2)) add("To", Array.from({ length: 1 + rnd(3) }, addr).join(pick([", ", ";", ","])));
  if (rnd(3) === 0) add("Cc", addr());
  if (rnd(4)) add("Subject", val() + (rnd(5) === 0 ? nl + pick([" ", "\t"]) + val() : ""));
  if (rnd(4)) add("Date", pick(dates));
  if (rnd(2)) add("Message-ID", pick(["<a@b>", "<a@b> <c@d>", "no-brackets", "< sp@x>", "<x<y@z>", "<é@x>"]));
  if (rnd(3) === 0) add("References", "<r1@x> <r2@x>\t<r1@x>");
  if (rnd(3) === 0) add(pick(["X-Gmail-Labels", "X-Keywords", "X-Folder"]), pick(["Inbox,Unread", "\"a, b\",Starred", "Category Promotions,Work,work,WORK", "Opened, Ünï, \"\"", "Spam"]));
  if (rnd(4) === 0) add(pick(["Status", "X-Status"]), pick(["RO", "F", "A", ""]));
  if (rnd(5) === 0) add("List-Id", "<list.x>");
  const head = Buffer.concat(hs.flatMap((h) => [h, Buffer.from(nl)]));
  const msg = Buffer.concat([head, part(0)]);
  const m = parseEml(msg.toString("latin1"));
  cases.push({ hex: msg.toString("hex"), out: { ...m, unread: m.unread ?? undefined } });
}
fs.writeFileSync("testdata/golden/fuzz.json", JSON.stringify(cases));
console.log(cases.length);
