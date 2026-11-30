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
    },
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
    // No proxy in a plain browser: remote images load directly in the preview.
    imageProxy: "",
    onQuickAlias: () => () => {},
  };
  window.echo = bridge;
}
