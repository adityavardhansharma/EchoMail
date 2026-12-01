// Sandboxed preload: the renderer's only door to the main process.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type EchoBridge, type OAuthResult } from "../shared/ipc";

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
  },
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
  onQuickAlias: (cb) => {
    const fn = () => cb();
    ipcRenderer.on(IPC.quickAlias, fn);
    return () => ipcRenderer.off(IPC.quickAlias, fn);
  },
  imageProxy: "echoimg://proxy/?u=",
};

contextBridge.exposeInMainWorld("echo", bridge);
