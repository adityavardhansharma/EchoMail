// Only for previewing the renderer in a plain browser during development (no Electron preload).
// The real app always uses the sandboxed preload bridge.
import type { EchoBridge } from "../../../shared/ipc";

export function installDevBridge() {
  if (window.echo) return;
  const KEY = "echomail-dev-session";
  const bridge: EchoBridge = {
    platform: "browser",
    device: "Browser preview",
    window: { minimize() {}, toggleMaximize() {}, close() {} },
    session: {
      get: async () => sessionStorage.getItem(KEY),
      set: async (t) => (sessionStorage.setItem(KEY, t), false),
      clear: async () => sessionStorage.removeItem(KEY),
      deviceId: async () => null,
    },
    mcpCommand: async () => ({ command: "node", args: ["<path to EchoMail>/out/main/mcp.js"] }),
    resend: { connect: async () => ({ ok: false, error: "Browser preview can't open the Resend sign-in. Paste an API key instead." }) },
    openExternal: (url) => void window.open(url, "_blank", "noopener"),
    copy: (text) => void navigator.clipboard?.writeText(text),
    mail: {
      notify: (n) => console.info("[notify]", n.title, n.body),
      setBadge: () => {},
      onOpenThread: () => () => {},
    },
    files: {
      saveAs: async (url) => (window.open(url, "_blank", "noopener"), { ok: true }),
      prepareDrag: async () => null,
      startDrag: () => {},
    },
    print: {
      pdf: async (html) => (printInTab(html), { ok: true }),
      paper: async (html) => (printInTab(html), { ok: true }),
    },
    // No proxy in a plain browser: remote images load directly in the preview.
    imageProxy: "",
    onQuickAlias: () => () => {},
    mailFiles: {
      pickImport: async () => ({ error: "Import reads files on your computer, so it needs the desktop app." }),
      reopenImport: async () => null,
      readImport: async () => ({ ok: false, error: "Needs the desktop app." }),
      beginExport: async () => null,
      writeExport: async () => ({ ok: false, written: 0, error: "Needs the desktop app." }),
      finishExport: async () => ({ ok: false }),
      showInFolder: () => {},
    },
  };
  window.echo = bridge;
}

/** Browser preview: the print document in a new tab, with the browser's own print dialog. */
function printInTab(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const w = window.open(url, "_blank", "noopener");
  if (!w) return;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
