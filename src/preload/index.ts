// Sandboxed preload: the renderer's only door to the main process.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type AppPrefsWire, type ComposeEvent, type EchoBridge, type ExportItemWire, type ImportChunk, type ImportSource, type OAuthResult } from "../shared/ipc";

const bridge: EchoBridge = {
  platform: process.platform,
  device: `EchoMail on ${process.platform}`,
  window: {
    minimize: () => ipcRenderer.send(IPC.minimize),
    toggleMaximize: () => ipcRenderer.send(IPC.toggleMaximize),
    close: () => ipcRenderer.send(IPC.close),
  },
  session: {
    get: () => ipcRenderer.invoke(IPC.sessionGet) as Promise<string | null>,
    set: (token) => ipcRenderer.invoke(IPC.sessionSet, token) as Promise<boolean>,
    clear: () => ipcRenderer.invoke(IPC.sessionClear) as Promise<void>,
    deviceId: () => ipcRenderer.invoke(IPC.deviceId) as Promise<string | null>,
    // Read while the page loads (the main process already has it in memory), so the first frame isn't blank.
    initial: (() => {
      try {
        const t = ipcRenderer.sendSync(IPC.sessionInitial) as unknown;
        return typeof t === "string" || t === null ? t : undefined;
      } catch {
        return undefined;
      }
    })(),
  },
  spellcheckOn: () => ipcRenderer.send(IPC.spellcheckOn),
  mcpCommand: () => ipcRenderer.invoke(IPC.mcpCommand) as Promise<{ command: string; args: string[] }>,
  resend: {
    connect: () => ipcRenderer.invoke(IPC.resendConnect) as Promise<OAuthResult>,
  },
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  copy: (text) => ipcRenderer.send(IPC.copy, text),
  mail: {
    notify: (n) => ipcRenderer.send(IPC.notify, n),
    setBadge: (count) => ipcRenderer.send(IPC.badge, count),
    onOpenThread: (cb) => {
      const fn = (_e: unknown, id: unknown) => typeof id === "string" && cb(id);
      ipcRenderer.on(IPC.openThread, fn);
      return () => ipcRenderer.off(IPC.openThread, fn);
    },
  },
  files: {
    saveAs: (url, filename) => ipcRenderer.invoke(IPC.saveAs, url, filename) as Promise<{ ok: boolean; error?: string; path?: string }>,
    prepareDrag: (url, filename) => ipcRenderer.invoke(IPC.prepareDrag, url, filename) as Promise<string | null>,
    startDrag: (token) => ipcRenderer.send(IPC.startDrag, token),
    saveAttachment: (id, filename) => ipcRenderer.invoke(IPC.saveAttachment, id, filename) as Promise<{ ok: boolean; error?: string; path?: string }>,
    prepareDragAttachment: (id, filename) => ipcRenderer.invoke(IPC.prepareDragAttachment, id, filename) as Promise<string | null>,
    prefetch: (kind, ids) => ipcRenderer.send(IPC.prefetch, kind, ids),
  },
  mailFiles: {
    pickImport: () => ipcRenderer.invoke(IPC.pickImport) as Promise<ImportSource | { error: string } | null>,
    reopenImport: (fingerprint) => ipcRenderer.invoke(IPC.reopenImport, fingerprint) as Promise<ImportSource | null>,
    readImport: (handle, offset, max) => ipcRenderer.invoke(IPC.readImport, handle, offset, max) as Promise<ImportChunk>,
    beginExport: (format) => ipcRenderer.invoke(IPC.beginExport, format) as Promise<{ handle: string; path: string } | null>,
    writeExport: (handle, items: ExportItemWire[]) => ipcRenderer.invoke(IPC.writeExport, handle, items) as Promise<{ ok: boolean; written: number; error?: string }>,
    finishExport: (handle, cancel) => ipcRenderer.invoke(IPC.finishExport, handle, cancel) as Promise<{ ok: boolean; path?: string }>,
    showInFolder: (path) => ipcRenderer.send(IPC.showInFolder, path),
  },
  print: {
    pdf: (html, name) => ipcRenderer.invoke(IPC.printPdf, html, name) as Promise<{ ok: boolean; path?: string; error?: string }>,
    paper: (html) => ipcRenderer.invoke(IPC.printPaper, html) as Promise<{ ok: boolean; error?: string }>,
  },
  compose: {
    popOut: (draftId) => ipcRenderer.send(IPC.composePopOut, draftId),
    popIn: (draftId) => ipcRenderer.send(IPC.composePopIn, draftId),
    relay: (e) => ipcRenderer.send(IPC.composeRelay, e),
    onEvent: (cb) => {
      const fn = (_e: unknown, ev: unknown) => cb(ev as ComposeEvent);
      ipcRenderer.on(IPC.composeEvent, fn);
      return () => ipcRenderer.off(IPC.composeEvent, fn);
    },
    onWindows: (cb) => {
      const fn = (_e: unknown, ids: unknown) => Array.isArray(ids) && cb(ids.filter((x): x is string => typeof x === "string"));
      ipcRenderer.on(IPC.composeWindows, fn);
      return () => ipcRenderer.off(IPC.composeWindows, fn);
    },
  },
  offline: {
    read: () => ipcRenderer.invoke(IPC.cacheRead) as Promise<string | null>,
    write: (json) => ipcRenderer.invoke(IPC.cacheWrite, json) as Promise<boolean>,
    clear: () => ipcRenderer.invoke(IPC.cacheClear) as Promise<void>,
    kv: {
      available: () => ipcRenderer.invoke(IPC.kvAvailable) as Promise<boolean>,
      get: (ns, key) => ipcRenderer.invoke(IPC.kvGet, ns, key) as Promise<string | null>,
      put: (ns, key, value) => ipcRenderer.invoke(IPC.kvPut, ns, key, value) as Promise<boolean>,
      del: (ns, key) => ipcRenderer.invoke(IPC.kvDel, ns, key) as Promise<boolean>,
      list: (ns) => ipcRenderer.invoke(IPC.kvList, ns) as Promise<{ key: string; size: number; mtime: number }[]>,
      load: (ns) => ipcRenderer.invoke(IPC.kvLoad, ns) as Promise<{ key: string; mtime: number; value: string }[]>,
      clear: (ns) => ipcRenderer.invoke(IPC.kvClear, ns) as Promise<boolean>,
    },
  },
  boot: {
    read: () => ipcRenderer.invoke(IPC.bootRead) as Promise<string | null>,
    write: (json) => ipcRenderer.invoke(IPC.bootWrite, json) as Promise<boolean>,
    clear: () => ipcRenderer.invoke(IPC.bootClear) as Promise<void>,
  },
  onSleep: (cb) => {
    const fn = (_e: unknown, sleeping: unknown) => typeof sleeping === "boolean" && cb(sleeping);
    ipcRenderer.on(IPC.windowSleep, fn);
    return () => ipcRenderer.off(IPC.windowSleep, fn);
  },
  appPrefs: {
    get: () => ipcRenderer.invoke(IPC.appPrefsGet) as Promise<AppPrefsWire>,
    set: (patch) => ipcRenderer.invoke(IPC.appPrefsSet, patch) as Promise<boolean>,
  },
  onQuickAlias: (cb) => {
    const fn = () => cb();
    ipcRenderer.on(IPC.quickAlias, fn);
    return () => ipcRenderer.off(IPC.quickAlias, fn);
  },
  imageProxy: "echoimg://proxy/?u=",
  blobBase: "echoblob://",
};

contextBridge.exposeInMainWorld("echo", bridge);
