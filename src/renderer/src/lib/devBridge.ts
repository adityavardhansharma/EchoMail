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
      clear: async () => (sessionStorage.removeItem(KEY), localStorage.removeItem("echomail-offline")),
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
    // Browser preview only: the snapshot lives in localStorage (the desktop app encrypts it with the OS keychain).
    offline: {
      read: async () => {
        try {
          return localStorage.getItem("echomail-offline");
        } catch {
          return null;
        }
      },
      write: async (json) => {
        try {
          localStorage.setItem("echomail-offline", json);
          return true;
        } catch {
          return false;
        }
      },
      clear: async () => localStorage.removeItem("echomail-offline"),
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
