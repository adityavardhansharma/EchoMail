// Print and Save as PDF: the renderer hands over a finished, sanitized document; it's laid out in a hidden,
// script-free window and either sent to the system print dialog or written to a PDF where the user chooses.
import { app, BrowserWindow, dialog } from "electron";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeFileName } from "../shared/fileName";

const MAX_HTML = 20 * 1024 * 1024;

async function layOut(html: string): Promise<BrowserWindow> {
  const w = new BrowserWindow({
    show: false,
    width: 820,
    height: 1100,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true, spellcheck: false },
  });
  // A temp file, not a data: URL (those are capped at 2 MB and cost a base64 copy of the whole document).
  const dir = await mkdtemp(join(app.getPath("temp"), "echomail-print-"));
  const file = join(dir, "print.html");
  try {
    await writeFile(file, html, { mode: 0o600 });
    // did-finish-load waits for the document and its images (proxied ones included); there are no scripts.
    await w.loadFile(file);
  } catch (e) {
    w.destroy();
    throw e;
  } finally {
    void rm(dir, { recursive: true, force: true });
  }
  return w;
}

export async function saveAsPdf(parent: BrowserWindow | null, html: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (typeof html !== "string" || html.length > MAX_HTML) return { ok: false, error: "That document is too large to print." };
  const pick = await (parent
    ? dialog.showSaveDialog(parent, { defaultPath: join(app.getPath("documents"), safeFileName(name, "pdf")), filters: [{ name: "PDF", extensions: ["pdf"] }] })
    : dialog.showSaveDialog({ defaultPath: join(app.getPath("documents"), safeFileName(name, "pdf")), filters: [{ name: "PDF", extensions: ["pdf"] }] }));
  if (pick.canceled || !pick.filePath) return { ok: false };
  const w = await layOut(html);
  try {
    const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: "A4", preferCSSPageSize: true, displayHeaderFooter: false });
    await writeFile(pick.filePath, pdf);
    return { ok: true, path: pick.filePath };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Couldn't write the PDF." };
  } finally {
    w.destroy();
  }
}

export async function printPaper(html: string): Promise<{ ok: boolean; error?: string }> {
  if (typeof html !== "string" || html.length > MAX_HTML) return { ok: false, error: "That document is too large to print." };
  const w = await layOut(html);
  return new Promise((resolve) => {
    w.webContents.print({ silent: false, printBackground: true }, (ok, reason) => {
      w.destroy();
      resolve(ok ? { ok: true } : { ok: false, error: reason === "cancelled" ? undefined : reason });
    });
  });
}
