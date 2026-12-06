// Random byte strings decoded by this runtime's TextDecoder, for charset parity tests (run under Electron-as-node).
const fs = require("fs");
let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const encs = ["utf-8","utf-16le","utf-16be","gbk","gb18030","big5","euc-kr","shift_jis","euc-jp","iso-2022-jp","windows-1252","iso-8859-2","koi8-r","x-user-defined","windows-874","macintosh","ibm866"];
const cases = [];
for (const enc of encs) {
  for (let k = 0; k < 400; k++) {
    const len = rnd(24); const b = [];
    for (let i = 0; i < len; i++) {
      const m = rnd(10);
      if (enc === "iso-2022-jp" && m === 0) { const esc = [[0x1b,0x24,0x42],[0x1b,0x28,0x42],[0x1b,0x28,0x4a],[0x1b,0x28,0x49],[0x1b,0x24,0x40],[0x1b],[0x1b,0x24],[0x1b,0x28]][rnd(8)]; b.push(...esc); }
      else if (m < 3) b.push(0x20 + rnd(0x5f));
      else if (m < 4) b.push(rnd(0x20));
      else if (m < 5 && enc.startsWith("gb")) { b.push(0x81 + rnd(0x7e), 0x30 + rnd(10), 0x81 + rnd(0x7e), 0x30 + rnd(10)); }
      else if (m < 5 && enc.startsWith("utf-8")) { b.push(0xf0 + rnd(5), 0x80 + rnd(0x40), 0x80 + rnd(0x40), 0x80 + rnd(0x40)); }
      else if (m < 7) b.push(0x80 + rnd(0x80), 0x40 + rnd(0xc0));
      else b.push(rnd(256));
    }
    cases.push({ enc, hex: Buffer.from(b).toString("hex"), out: new TextDecoder(enc).decode(Uint8Array.from(b)) });
  }
}
fs.writeFileSync(process.argv[2], JSON.stringify(cases));
console.log(cases.length);
