import { app, BrowserWindow, clipboard, ipcMain, session, shell, type WebContents } from "electron";
import { join } from "node:path";
import { IPC } from "../shared/ipc";
import { connectResend } from "./oauth";
import { clearSession, getSession, setSession } from "./sessionStore";

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const OAUTH_CLIENT_ID = import.meta.env.MAIN_VITE_RESEND_OAUTH_CLIENT_ID as string | undefined;

/** Only these schemes may leave the app, and only to the system browser / mail handler. */
function safeExternal(url: string): boolean {
  try {
    return ["https:", "http:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function lockDown(contents: WebContents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (safeExternal(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e, url) => {
    const allowed = isDev ? url.startsWith(process.env.ELECTRON_RENDERER_URL as string) : url.startsWith("file://");
    if (!allowed) {
      e.preventDefault();
      if (safeExternal(url)) void shell.openExternal(url);
    }
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    frame: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    backgroundColor: "#0b0b0c",
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  lockDown(win.webContents);
  win.once("ready-to-show", () => win.show());
  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL as string);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

function registerIpc() {
  const winOf = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender);
  ipcMain.on(IPC.minimize, (e) => winOf(e)?.minimize());
  ipcMain.on(IPC.toggleMaximize, (e) => {
    const w = winOf(e);
    if (w) w.isMaximized() ? w.unmaximize() : w.maximize();
  });
  ipcMain.on(IPC.close, (e) => winOf(e)?.close());

  ipcMain.handle(IPC.sessionGet, () => getSession());
  ipcMain.handle(IPC.sessionSet, (_e, token: unknown) => (typeof token === "string" && token.length < 200 ? setSession(token) : false));
  ipcMain.handle(IPC.sessionClear, () => clearSession());

  ipcMain.handle(IPC.resendConnect, () => connectResend(OAUTH_CLIENT_ID, (url) => shell.openExternal(url)));

  ipcMain.on(IPC.openExternal, (_e, url: unknown) => {
    if (typeof url === "string" && safeExternal(url)) void shell.openExternal(url);
  });
  ipcMain.on(IPC.copy, (_e, text: unknown) => {
    if (typeof text === "string" && text.length < 10_000) clipboard.writeText(text);
  });
}

app.whenReady().then(() => {
  // Deny every permission request (camera, notifications prompt, geolocation…) unless we add one deliberately.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  registerIpc();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("web-contents-created", (_e, contents) => lockDown(contents));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
