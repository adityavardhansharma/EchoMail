// Sandboxed preload: the renderer's only door to the main process.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type EchoBridge, type ExportItemWire, type ImportChunk, type ImportSource, type OAuthResult } from "../shared/ipc";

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
  },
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
  onQuickAlias: (cb) => {
    const fn = () => cb();
    ipcRenderer.on(IPC.quickAlias, fn);
    return () => ipcRenderer.off(IPC.quickAlias, fn);
  },
  imageProxy: "echoimg://proxy/?u=",
};

contextBridge.exposeInMainWorld("echo", bridge);
