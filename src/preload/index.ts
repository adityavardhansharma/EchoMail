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
};

contextBridge.exposeInMainWorld("echo", bridge);
