import { app, BrowserWindow, clipboard, ipcMain, Notification, session, shell, type WebContents } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "../shared/ipc";
import { connectResend } from "./oauth";
import { clearSession, getDeviceId, getSession, setSession } from "./sessionStore";
import { clearOfflineCache, readOfflineCache, writeOfflineCache } from "./offlineCache";
import { initDragCleanup, isStorageUrl, prepareDrag, saveAs, startDrag } from "./files";
import { handleImageScheme, registerImageScheme } from "./imageProxy";
import { setupQuickAlias } from "./tray";
import { isDraftId, validComposeEvent } from "../shared/compose";
import { beginExport, finishExport, pickImport, readImport, reopenImport, showInFolder, writeExport } from "./mailFiles";
import { printPaper, saveAsPdf } from "./print";

// Hyprland / Sway / minimal Linux desktops aren't recognized by Chromium's OSCrypt,
// so tell Electron to use the Freedesktop Secret Service (gnome-keyring / libsecret).
if (process.platform === "linux" && !app.commandLine.hasSwitch("password-store") && !process.env.XDG_CURRENT_DESKTOP?.toLowerCase().includes("kde")) {
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

// `EchoMail --mcp`: run as the MCP server for an AI agent (stdio), with no window. See src/mcp.
const MCP_MODE = process.argv.includes("--mcp");

if (!MCP_MODE) registerImageScheme();

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const OAUTH_CLIENT_ID = import.meta.env.MAIN_VITE_RESEND_OAUTH_CLIENT_ID as string | undefined;
const APP_URL = isDev
  ? new URL(process.env.ELECTRON_RENDERER_URL as string).origin
  : pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).toString();

function isAppUrl(url: string): boolean {
  try {
    return isDev ? new URL(url).origin === APP_URL : url.split("#")[0].split("?")[0] === APP_URL;
  } catch {
    return false;
  }
}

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
    if (isAppUrl(url)) return;
    e.preventDefault();
    if (safeExternal(url)) void shell.openExternal(url);
  });
  contents.on("will-redirect", (e, url) => {
    if (!isAppUrl(url)) e.preventDefault();
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
}

/** The main window. Pop-out compose windows are extra and never count as it. */
let mainWindow: BrowserWindow | null = null;
/** Drafts open in their own windows. */
const composeWindows = new Map<string, BrowserWindow>();

function announceComposeWindows() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.composeWindows, [...composeWindows.keys()]);
}

function appWindow(opts: { width: number; height: number; minWidth: number; minHeight: number; hash?: string }) {
  const win = new BrowserWindow({
    width: opts.width,
    height: opts.height,
    minWidth: opts.minWidth,
    minHeight: opts.minHeight,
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
  if (isDev) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL as string}${opts.hash ? `#${opts.hash}` : ""}`);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"), opts.hash ? { hash: opts.hash } : undefined);
  return win;
}

function createWindow() {
  const win = appWindow({ width: 1280, height: 800, minWidth: 480, minHeight: 480 });
  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.on("did-finish-load", announceComposeWindows);
  return win;
}

/** A draft in its own window, placed beside the main one. Opening it again just brings it forward. */
function popOutCompose(draftId: string) {
  const open = composeWindows.get(draftId);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const win = appWindow({ width: 760, height: 720, minWidth: 520, minHeight: 460, hash: `compose=${draftId}` });
  if (mainWindow && !mainWindow.isDestroyed()) {
    const b = mainWindow.getBounds();
    win.setPosition(b.x + Math.max(40, b.width - 800), b.y + 60);
  }
  composeWindows.set(draftId, win);
  win.on("closed", () => {
    if (composeWindows.get(draftId) === win) composeWindows.delete(draftId);
    announceComposeWindows();
  });
  announceComposeWindows();
}

/** How an agent app starts the MCP server: the installed app with --mcp, or Node on the built script in development. */
function mcpCommand(): { command: string; args: string[] } {
  if (!app.isPackaged) return { command: "node", args: [join(app.getAppPath(), "out/main/mcp.js")] };
  // An AppImage runs from a temporary mount; the stable path is the .AppImage file itself.
  return { command: process.env.APPIMAGE || process.execPath, args: ["--mcp"] };
}

function registerIpc() {
  const winOf = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender);
  const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => {
    const f = e.senderFrame;
    return !!f && f === e.sender.mainFrame && isAppUrl(f.url);
  };
  const handle = (ch: string, fn: (e: Electron.IpcMainInvokeEvent, ...a: unknown[]) => unknown) =>
    ipcMain.handle(ch, (e, ...a) => (trusted(e) ? fn(e, ...a) : null));
  const on = (ch: string, fn: (e: Electron.IpcMainEvent, ...a: unknown[]) => void) =>
    ipcMain.on(ch, (e, ...a) => {
      if (trusted(e)) fn(e, ...a);
    });

  on(IPC.minimize, (e) => winOf(e)?.minimize());
  on(IPC.toggleMaximize, (e) => {
    const w = winOf(e);
    if (w) w.isMaximized() ? w.unmaximize() : w.maximize();
  });
  on(IPC.close, (e) => winOf(e)?.close());

  on(IPC.composePopOut, (_e, draftId: unknown) => {
    if (isDraftId(draftId)) popOutCompose(draftId);
  });
  on(IPC.composePopIn, (e, draftId: unknown) => {
    if (!isDraftId(draftId) || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send(IPC.composeEvent, { type: "open", draftId });
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    const w = winOf(e);
    if (w && w !== mainWindow) w.close();
  });
  on(IPC.composeRelay, (e, ev: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || winOf(e) === mainWindow || !validComposeEvent(ev)) return;
    mainWindow.webContents.send(IPC.composeEvent, ev);
  });

  handle(IPC.sessionGet, () => getSession());
  handle(IPC.sessionSet, (_e, token: unknown) => (typeof token === "string" && token.length < 200 ? setSession(token) : false));
  // Signing out also forgets the mail kept for offline reading.
  handle(IPC.sessionClear, () => (clearSession(), clearOfflineCache()));
  handle(IPC.cacheRead, () => readOfflineCache());
  handle(IPC.cacheWrite, (_e, json: unknown) => (typeof json === "string" ? writeOfflineCache(json) : false));
  handle(IPC.cacheClear, () => clearOfflineCache());
  handle(IPC.deviceId, () => getDeviceId());
  handle(IPC.mcpCommand, () => mcpCommand());

  handle(IPC.resendConnect, () => connectResend(OAUTH_CLIENT_ID, (url) => shell.openExternal(url)));

  on(IPC.openExternal, (_e, url: unknown) => {
    if (typeof url === "string" && safeExternal(url)) void shell.openExternal(url);
  });
  on(IPC.copy, (_e, text: unknown) => {
    if (typeof text === "string" && text.length < 10_000) clipboard.writeText(text);
  });

  on(IPC.notify, (e, n: unknown) => {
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
  on(IPC.badge, (_e, count: unknown) => {
    if (typeof count === "number" && Number.isFinite(count)) app.setBadgeCount(Math.max(0, Math.min(99_999, Math.floor(count))));
  });

  handle(IPC.saveAs, (e, url: unknown, filename: unknown) =>
    typeof url === "string" && typeof filename === "string" && isStorageUrl(url) ? saveAs(winOf(e), url, filename) : { ok: false, error: "Not a storage link." },
  );
  handle(IPC.prepareDrag, async (_e, url: unknown, filename: unknown) => {
    if (typeof url !== "string" || typeof filename !== "string" || !isStorageUrl(url)) return null;
    try {
      return await prepareDrag(url, filename);
    } catch {
      return null;
    }
  });
  on(IPC.startDrag, (e, token: unknown) => {
    if (typeof token === "string") startDrag(e.sender, token);
  });

  const str = (x: unknown, max = 200) => typeof x === "string" && x.length <= max;
  handle(IPC.pickImport, async (e) => {
    try {
      return await pickImport(winOf(e));
    } catch (err) {
      return { error: err instanceof Error ? err.message : "Couldn't open that file." };
    }
  });
  handle(IPC.reopenImport, (_e, fp: unknown) => (str(fp) ? reopenImport(fp as string) : null));
  handle(IPC.readImport, (_e, handleId: unknown, offset: unknown, max: unknown) => {
    if (!str(handleId, 40) || typeof offset !== "number" || typeof max !== "number" || offset < 0) return { ok: false, error: "Bad request." };
    try {
      return readImport(handleId as string, offset, Math.max(1, Math.min(200, max)));
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Reading the file failed." };
    }
  });
  handle(IPC.beginExport, (e, format: unknown) => (format === "mbox" || format === "zip" ? beginExport(winOf(e), format) : null));
  handle(IPC.writeExport, (_e, handleId: unknown, items: unknown) => (str(handleId, 40) && Array.isArray(items) ? writeExport(handleId as string, items) : { ok: false, written: 0, error: "Bad request." }));
  handle(IPC.finishExport, (_e, handleId: unknown, cancel: unknown) => (str(handleId, 40) ? finishExport(handleId as string, cancel === true) : { ok: false }));
  on(IPC.showInFolder, (_e, path: unknown) => {
    if (str(path, 4096)) showInFolder(path as string);
  });
  handle(IPC.printPdf, (e, html: unknown, name: unknown) => (typeof html === "string" && str(name, 300) ? saveAsPdf(winOf(e), html, name as string) : { ok: false, error: "Bad request." }));
  handle(IPC.printPaper, (_e, html: unknown) => (typeof html === "string" ? printPaper(html) : { ok: false, error: "Bad request." }));
}

if (MCP_MODE) {
  app.dock?.hide();
  app.disableHardwareAcceleration();
  app
    .whenReady()
    .then(() => import("../mcp/run"))
    .then((m) => m.runStdio())
    .then(() => app.exit(0))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      app.exit(1);
    });
} else app.whenReady().then(() => {
  // Deny every permission request (camera, notifications prompt, geolocation…) unless we add one deliberately.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  initDragCleanup();
  handleImageScheme();
  registerIpc();
  createWindow();
  setupQuickAlias(() => mainWindow);
  app.on("activate", () => {
    if (!mainWindow) createWindow();
  });
});

app.on("web-contents-created", (_e, contents) => lockDown(contents));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !MCP_MODE) app.quit();
});
