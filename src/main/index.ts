import { app, BrowserWindow, clipboard, ipcMain, Notification, session, shell, type WebContents } from "electron";
import { join } from "node:path";
import { IPC } from "../shared/ipc";
import { connectResend } from "./oauth";
import { clearSession, getDeviceId, getSession, setSession } from "./sessionStore";
import { isStorageUrl, prepareDrag, saveAs, startDrag } from "./files";
import { handleImageScheme, registerImageScheme } from "./imageProxy";
import { setupQuickAlias } from "./tray";
import { beginExport, finishExport, pickImport, readImport, reopenImport, showInFolder, writeExport } from "./mailFiles";

// Hyprland / Sway / minimal Linux desktops aren't recognized by Chromium's OSCrypt,
// so tell Electron to use the Freedesktop Secret Service (gnome-keyring / libsecret).
if (process.platform === "linux" && !app.commandLine.hasSwitch("password-store") && !process.env.XDG_CURRENT_DESKTOP?.toLowerCase().includes("kde")) {
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

registerImageScheme();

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
    minWidth: 480,
    minHeight: 480,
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
  ipcMain.handle(IPC.deviceId, () => getDeviceId());

  ipcMain.handle(IPC.resendConnect, () => connectResend(OAUTH_CLIENT_ID, (url) => shell.openExternal(url)));

  ipcMain.on(IPC.openExternal, (_e, url: unknown) => {
    if (typeof url === "string" && safeExternal(url)) void shell.openExternal(url);
  });
  ipcMain.on(IPC.copy, (_e, text: unknown) => {
    if (typeof text === "string" && text.length < 10_000) clipboard.writeText(text);
  });

  ipcMain.on(IPC.notify, (e, n: unknown) => {
    const x = n as { title?: unknown; body?: unknown; threadId?: unknown };
    if (!Notification.isSupported() || typeof x?.title !== "string" || typeof x.body !== "string" || typeof x.threadId !== "string") return;
    const note = new Notification({ title: x.title.slice(0, 120), body: x.body.slice(0, 240), silent: false });
    const sender = e.sender;
    note.on("click", () => {
      const w = BrowserWindow.fromWebContents(sender);
      if (w) {
        if (w.isMinimized()) w.restore();
        w.focus();
      }
      if (!sender.isDestroyed()) sender.send(IPC.openThread, x.threadId);
    });
    note.show();
  });
  ipcMain.on(IPC.badge, (_e, count: unknown) => {
    if (typeof count === "number" && Number.isFinite(count)) app.setBadgeCount(Math.max(0, Math.min(99_999, Math.floor(count))));
  });

  ipcMain.handle(IPC.saveAs, (e, url: unknown, filename: unknown) =>
    typeof url === "string" && typeof filename === "string" && isStorageUrl(url) ? saveAs(winOf(e), url, filename) : { ok: false, error: "Not a storage link." },
  );
  ipcMain.handle(IPC.prepareDrag, async (_e, url: unknown, filename: unknown) => {
    if (typeof url !== "string" || typeof filename !== "string" || !isStorageUrl(url)) return null;
    try {
      return await prepareDrag(url, filename);
    } catch {
      return null;
    }
  });
  ipcMain.on(IPC.startDrag, (e, token: unknown) => {
    if (typeof token === "string") startDrag(e.sender, token);
  });

  const str = (x: unknown, max = 200) => typeof x === "string" && x.length <= max;
  ipcMain.handle(IPC.pickImport, async (e) => {
    try {
      return await pickImport(winOf(e));
    } catch (err) {
      return { error: err instanceof Error ? err.message : "Couldn't open that file." };
    }
  });
  ipcMain.handle(IPC.reopenImport, (_e, fp: unknown) => (str(fp) ? reopenImport(fp as string) : null));
  ipcMain.handle(IPC.readImport, (_e, handle: unknown, offset: unknown, max: unknown) => {
    if (!str(handle, 40) || typeof offset !== "number" || typeof max !== "number" || offset < 0) return { ok: false, error: "Bad request." };
    try {
      return readImport(handle as string, offset, Math.max(1, Math.min(200, max)));
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Reading the file failed." };
    }
  });
  ipcMain.handle(IPC.beginExport, (e, format: unknown) => (format === "mbox" || format === "zip" ? beginExport(winOf(e), format) : null));
  ipcMain.handle(IPC.writeExport, (_e, handle: unknown, items: unknown) => (str(handle, 40) && Array.isArray(items) ? writeExport(handle as string, items) : { ok: false, written: 0, error: "Bad request." }));
  ipcMain.handle(IPC.finishExport, (_e, handle: unknown, cancel: unknown) => (str(handle, 40) ? finishExport(handle as string, cancel === true) : { ok: false }));
  ipcMain.on(IPC.showInFolder, (_e, path: unknown) => {
    if (str(path, 4096)) showInFolder(path as string);
  });
}

app.whenReady().then(() => {
  // Deny every permission request (camera, notifications prompt, geolocation…) unless we add one deliberately.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  handleImageScheme();
  registerIpc();
  createWindow();
  setupQuickAlias(() => BrowserWindow.getAllWindows()[0] ?? null);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("web-contents-created", (_e, contents) => lockDown(contents));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
