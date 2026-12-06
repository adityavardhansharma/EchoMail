// @vitest-environment jsdom
// The message HTML pipeline (sanitize + dark-mode remap) on a heavy designed newsletter: first open (nothing
// prepared yet) and reopen (j/k back, or a message pre-rendered at idle). No backend needed: runs in CI.
// Run: pnpm bench sanitize
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import { prepareMessageHtml, type Palette } from "../../src/renderer/src/lib/sanitize";

const OUT = join(import.meta.dirname, "results");

/** Nested tables, inline backgrounds and colors, images and links: ~130 KB, like a retail newsletter. */
export function newsletter(seed = 0): string {
  const cell = (i: number) =>
    `<td style="background-color:#${((i * 7919 + seed) % 0xffffff).toString(16).padStart(6, "0")};color:#333;padding:8px" bgcolor="#f4f4f4"><table width="600"><tr><td style="background:#ffffff"><font color="#222222">Item ${i} <a href="https://example.com/${i}">link ${i}</a></font><img src="https://img.example.com/${i}.png" width="120" height="80"><p style="color:rgb(40,40,40)">Lorem ipsum dolor sit amet ${i}</p></td></tr></table></td>`;
  let rows = "";
  for (let r = 0; r < 120; r++) rows += `<tr>${cell(r * 3)}${cell(r * 3 + 1)}${cell(r * 3 + 2)}</tr>`;
  return `<html><head><style>.x{color:#111;background:#fafafa} td{color:#444}</style></head><body style="background-color:#eeeeee"><!-- ${seed} --><table width="640" bgcolor="#ffffff" style="background-color:#ffffff">${rows}</table></body></html>`;
}

const palette: Palette = { dark: true, bg: "#0b0b0c", ink: "#e8e8e8", soft: "#bbbbbb", faint: "#888888", line: "#333333" };
const opts = { allowRemote: true, proxy: "echoimg://proxy/?u=", inline: {}, palette };
const pct = (xs: number[], p: number) => Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] * 10) / 10;

describe("sanitize pipeline", () => {
  it("measures", () => {
    const first: number[] = [];
    const again: number[] = [];
    prepareMessageHtml(newsletter(-1), opts); // warm the JIT
    for (let i = 0; i < 12; i++) {
      const html = newsletter(i); // a different body each time: nothing cached
      let t = performance.now();
      prepareMessageHtml(html, opts);
      first.push(performance.now() - t);
      t = performance.now();
      prepareMessageHtml(html, opts);
      again.push(performance.now() - t);
    }
    const result = {
      at: new Date().toISOString(),
      htmlKB: Math.round(newsletter(0).length / 1024),
      firstOpenP50Ms: pct(first, 0.5),
      firstOpenP90Ms: pct(first, 0.9),
      reopenP50Ms: pct(again, 0.5),
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `sanitize${process.env.BENCH_TAG ? `.${process.env.BENCH_TAG}` : ""}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  });
});
