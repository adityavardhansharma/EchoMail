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
    spellcheckOn() {},
    session: {
      get: async () => sessionStorage.getItem(KEY),
      set: async (t) => (sessionStorage.setItem(KEY, t), false),
      clear: async () => (sessionStorage.removeItem(KEY), localStorage.removeItem("echomail-offline")),
      deviceId: async () => null,
      initial: undefined,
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
      saveAttachment: async () => ({ ok: false, error: "unavailable" }),
      prepareDragAttachment: async () => null,
      prefetch: () => {},
    },
    print: {
      pdf: async (html) => (printInTab(html), { ok: true }),
      paper: async (html) => (printInTab(html), { ok: true }),
    },
    compose: {
      popOut: (draftId) => void window.open(`${location.origin}/#compose=${draftId}`, `compose-${draftId}`, "popup,width=760,height=720"),
      popIn: (draftId) => (channel().postMessage({ type: "open", draftId }), window.close()),
      relay: (e) => channel().postMessage(e),
      onEvent: (cb) => {
        const c = channel();
        const fn = (m: MessageEvent) => m.data?.type !== "window" && cb(m.data);
        c.addEventListener("message", fn);
        return () => c.removeEventListener("message", fn);
      },
      onWindows: (cb) => {
        const open = new Set<string>();
        const c = channel();
        const fn = (m: MessageEvent) => {
          if (m.data?.type !== "window") return;
          if (m.data.open) open.add(m.data.draftId);
          else open.delete(m.data.draftId);
          cb([...open]);
        };
        c.addEventListener("message", fn);
        return () => c.removeEventListener("message", fn);
      },
    },
    boot: {
      read: async () => null,
      write: async () => false,
      clear: async () => undefined,
    },
    onSleep: () => () => {},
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
      kv: {
        available: async () => false,
        get: async () => null,
        put: async () => false,
        del: async () => false,
        list: async () => [],
        load: async () => [],
        clear: async () => false,
      },
    },
    // No proxy in a plain browser: remote images load directly in the preview.
    imageProxy: "",
    blobBase: "",
    onQuickAlias: () => () => {},
    appPrefs: { get: async () => ({ keepRunning: false, openAtLogin: false, tray: false, platform: "browser" }), set: async () => false },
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
  if (location.hash.startsWith("#compose=")) channel();
}

let bc: BroadcastChannel | null = null;
/** Browser preview: pop-out windows talk to the main tab over a BroadcastChannel instead of IPC. */
function channel(): BroadcastChannel {
  if (!bc) {
    bc = new BroadcastChannel("echomail-compose");
    const m = /^#compose=([a-z0-9]+)$/.exec(location.hash);
    if (m) {
      bc.postMessage({ type: "window", draftId: m[1], open: true });
      addEventListener("beforeunload", () => bc?.postMessage({ type: "window", draftId: m[1], open: false }));
    }
  }
  return bc;
}

/** Browser preview: the print document in a new tab, with the browser's own print dialog. */
function printInTab(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const w = window.open(url, "_blank", "noopener");
  if (!w) return;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
