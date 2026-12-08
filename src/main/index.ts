import { app, BrowserWindow, clipboard, ipcMain, Notification, session, shell, type WebContents } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "../shared/ipc";
import { connectResend } from "./oauth";
import { clearSession, getDeviceId, getSession, sessionToken, setSession } from "./sessionStore";
import { spawn } from "node:child_process";
import { clearOfflineCache, readOfflineCache, writeOfflineCache } from "./offlineCache";
import { clearBootCache, prewarmBootCache, readBootCache, writeBootCache } from "./bootCache";
import { initDragCleanup, isStorageUrl, prepareDrag, prepareDragAttachment, saveAs, saveAttachment, startDrag } from "./files";
import { forgetCache, helper, helperJson, helperPath, helperPid, helperRequest, initHelper } from "./helper";
import { handleImageScheme, registerImageScheme } from "./imageProxy";
import { isAppImage, stabilizeAppImage, stabilizeInstall, stableHelperPath, stableLauncherPath } from "./appImage";
import { setupQuickAlias } from "./tray";
import { isDraftId, validComposeEvent } from "../shared/compose";
import { beginExport, finishExport, pickImport, readImport, reopenImport, showInFolder, writeExport } from "./mailFiles";
import { beginExportNative, finishExportNative, isNative, pickImportNative, readImportNative, reopenImportNative, writeExportNative } from "./mailFilesNative";
import { printPaper, saveAsPdf } from "./print";
import { getPrefs, initLifecycle, keepOnClose, openedAtLogin, quitShortcut, refreshOpenAtLogin, reveal, setPrefs } from "./lifecycle";
import { benchEnabled, benchExtraPids, benchToken, bootMark, runBench } from "./bench";

declare const __ECHOMAIL_CONVEX_URL__: string;

// Hyprland / Sway / minimal Linux desktops aren't recognized by Chromium's OSCrypt,
// so tell Electron to use the Freedesktop Secret Service (gnome-keyring / libsecret).
if (process.platform === "linux" && !app.commandLine.hasSwitch("password-store") && !process.env.XDG_CURRENT_DESKTOP?.toLowerCase().includes("kde")) {
  app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

// Keep Chromium's memory and background subsystem footprint lean across platforms.
const MCP_MODE = process.argv.includes("--mcp");
if (!MCP_MODE) {
  app.commandLine.appendSwitch("js-flags", "--max-old-space-size=256 --optimize-for-size");
  app.commandLine.appendSwitch("disk-cache-size", String(50 * 1024 * 1024));
  app.commandLine.appendSwitch(
    "disable-features",
    "AutofillServerCommunication,Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions",
  );
  registerImageScheme();
}

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const OAUTH_CLIENT_ID = import.meta.env.MAIN_VITE_RESEND_OAUTH_CLIENT_ID as string | undefined;
/** The app's pages: the mail window (index) and a pop-out draft (compose). From Vite's server in dev. */
type Page = "index" | "compose";
const rendererFile = (page: Page) => join(import.meta.dirname, `../renderer/${page}.html`);
const DEV_ORIGIN = isDev ? new URL(process.env.ELECTRON_RENDERER_URL as string).origin : null;
const APP_PAGES = new Set((["index", "compose"] as const).map((p) => pathToFileURL(rendererFile(p)).toString()));

function isAppUrl(url: string): boolean {
  try {
    if (DEV_ORIGIN) return new URL(url).origin === DEV_ORIGIN;
    return APP_PAGES.has(url.split("#")[0].split("?")[0]);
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

function appWindow(opts: { width: number; height: number; minWidth: number; minHeight: number; page: Page; hash?: string; hidden?: boolean }) {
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
      spellcheck: true, // the checker itself stays off until a draft opens (IPC.spellcheckOn)
    },
  });
  lockDown(win.webContents);
  quitShortcut(win.webContents);
  // Started at login: load everything now, show nothing until the app is opened.
  if (!opts.hidden) win.once("ready-to-show", () => win.show());
  if (DEV_ORIGIN) void win.loadURL(`${DEV_ORIGIN}/${opts.page}.html${opts.hash ? `#${opts.hash}` : ""}`);
  else void win.loadFile(rendererFile(opts.page), opts.hash ? { hash: opts.hash } : undefined);
  return win;
}

/** DNS, TCP and TLS to the backend while the page loads, so the app's WebSocket doesn't start cold. */
function preconnectConvex() {
  const url = typeof __ECHOMAIL_CONVEX_URL__ === "string" ? __ECHOMAIL_CONVEX_URL__ : "";
  if (!/^https?:\/\//.test(url)) return;
  try {
    session.defaultSession.preconnect({ url, numSockets: 1 });
  } catch {
    /* only a head start */
  }
}

function createWindow(hidden = false) {
  const win = appWindow({ width: 1280, height: 800, minWidth: 480, minHeight: 480, page: "index", hidden });
  mainWindow = win;
  keepOnClose(win);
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
  const win = appWindow({ width: 760, height: 720, minWidth: 520, minHeight: 460, page: "compose", hash: `compose=${draftId}` });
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

/**
 * How an agent app starts the MCP server: the native helper (≈15 MB, instant) when it's there, else the installed
 * app with --mcp, or Node on the built script in development.
 */
function mcpCommand(): { command: string; args: string[] } {
  const bin = helperPath();
  // AppImage: never a path inside the temporary mount or with a version in it, so agent configs survive updates.
  // The helper copy at the stable path is refreshed at every launch (appImage.ts); this makes sure it's there now.
  if (isAppImage()) {
    if (bin) {
      void stabilizeAppImage(bin);
      return { command: stableHelperPath(), args: ["mcp"] };
    }
    return { command: stableLauncherPath(), args: ["--mcp"] };
  }
  if (bin) return { command: bin, args: ["mcp"] };
  if (!app.isPackaged) return { command: "node", args: [join(app.getAppPath(), "out/main/mcp.js")] };
  return { command: process.execPath, args: ["--mcp"] };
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
    reveal(mainWindow);
    const w = winOf(e);
    if (w && w !== mainWindow) w.close();
  });
  on(IPC.composeRelay, (e, ev: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || winOf(e) === mainWindow || !validComposeEvent(ev)) return;
    mainWindow.webContents.send(IPC.composeEvent, ev);
  });

  handle(IPC.sessionGet, () => getSession());
  on(IPC.spellcheckOn, () => {
    if (!session.defaultSession.isSpellCheckerEnabled()) session.defaultSession.setSpellCheckerEnabled(true);
  });
  ipcMain.on(IPC.sessionInitial, (e) => {
    bootMark("sessionInitialAnswered");
    e.returnValue = trusted(e) ? getSession() : undefined;
  });
  handle(IPC.sessionSet, (_e, token: unknown) => (typeof token === "string" && token.length < 200 ? setSession(token) : false));
  // Signing out also forgets the mail kept for offline reading and boot snapshot.
  handle(IPC.sessionClear, async () => {
    clearSession();
    clearOfflineCache();
    await clearBootCache();
    await forgetCache(); // cached mail and files go with the session, and so does the key they were sealed with
  });
  handle(IPC.bootRead, () => readBootCache());
  handle(IPC.bootWrite, (_e, json: unknown) => (typeof json === "string" ? writeBootCache(json) : false));
  handle(IPC.bootClear, () => clearBootCache());
  handle(IPC.cacheRead, () => readOfflineCache());
  handle(IPC.cacheWrite, (_e, json: unknown) => (typeof json === "string" ? writeOfflineCache(json) : false));
  handle(IPC.cacheClear, () => clearOfflineCache());
  const name = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(x);
  handle(IPC.kvAvailable, async () => !!(await helper()));
  handle(IPC.kvGet, async (_e, ns: unknown, key: unknown) => {
    if (!name(ns) || !name(key)) return null;
    const r = await helperRequest("GET", `/v1/kv/${ns}/${key}`);
    if (!r || r.status !== 200) {
      r?.body.resume();
      return null;
    }
    const chunks: Buffer[] = [];
    for await (const c of r.body) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  });
  handle(IPC.kvPut, async (_e, ns: unknown, key: unknown, value: unknown) => {
    if (!name(ns) || !name(key) || typeof value !== "string" || value.length > 16 * 1024 * 1024) return false;
    const r = await helperRequest("PUT", `/v1/kv/${ns}/${key}`, { body: Buffer.from(value, "utf8") });
    r?.body.resume();
    return !!r && r.status < 300;
  });
  handle(IPC.kvDel, async (_e, ns: unknown, key: unknown) => {
    if (!name(ns) || !name(key)) return false;
    const r = await helperRequest("DELETE", `/v1/kv/${ns}/${key}`);
    r?.body.resume();
    return !!r && r.status < 300;
  });
  handle(IPC.kvList, async (_e, ns: unknown) => {
    if (!name(ns)) return [];
    const r = await helperJson<{ keys?: { key: string; size: number; mtime: number }[] }>("GET", `/v1/kv/${ns}`);
    return r?.value?.keys ?? [];
  });
  // A whole namespace with its values in one round trip.
  handle(IPC.kvLoad, async (_e, ns: unknown) => {
    if (!name(ns)) return [];
    const r = await helperJson<{ entries?: { key: string; mtime: number; value: string }[] }>("GET", `/v1/kv/${ns}?values=1`);
    return r?.value?.entries ?? [];
  });
  handle(IPC.kvClear, async (_e, ns: unknown) => {
    if (!name(ns)) return false;
    const r = await helperRequest("DELETE", `/v1/kv/${ns}`);
    r?.body.resume();
    return !!r && r.status < 300;
  });
  handle(IPC.deviceId, () => getDeviceId());
  handle(IPC.mcpCommand, () => mcpCommand());
  handle(IPC.appPrefsGet, () => getPrefs());
  handle(IPC.appPrefsSet, (_e, patch: unknown) => {
    if (!patch || typeof patch !== "object") return false;
    const p = patch as Record<string, unknown>;
    return setPrefs({
      keepRunning: typeof p.keepRunning === "boolean" ? p.keepRunning : undefined,
      openAtLogin: typeof p.openAtLogin === "boolean" ? p.openAtLogin : undefined,
    });
  });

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
      reveal(BrowserWindow.fromWebContents(sender));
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
  const attId = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(x);
  handle(IPC.saveAttachment, async (e, id: unknown, filename: unknown) => {
    if (!attId(id) || typeof filename !== "string") return { ok: false, error: "Bad request." };
    return (await saveAttachment(winOf(e), id as string, filename)) ?? { ok: false, error: "unavailable" };
  });
  handle(IPC.prepareDragAttachment, (_e, id: unknown, filename: unknown) => (attId(id) && typeof filename === "string" ? prepareDragAttachment(id as string, filename) : null));
  on(IPC.prefetch, (_e, kind: unknown, ids: unknown) => {
    if ((kind !== "att" && kind !== "body") || !Array.isArray(ids)) return;
    const list = ids.filter(attId).slice(0, 50);
    if (list.length) void helperRequest("POST", "/v1/blob/prefetch", { session: sessionToken(), json: { kind, ids: list } }).then((r) => r?.body.resume());
  });
  on(IPC.startDrag, (e, token: unknown) => {
    if (typeof token === "string") startDrag(e.sender, token);
  });

  const str = (x: unknown, max = 200) => typeof x === "string" && x.length <= max;
  handle(IPC.pickImport, async (e) => {
    try {
      const native = await pickImportNative(winOf(e));
      return native !== undefined ? native : await pickImport(winOf(e));
    } catch (err) {
      return { error: err instanceof Error ? err.message : "Couldn't open that file." };
    }
  });
  handle(IPC.reopenImport, async (_e, fp: unknown) => {
    if (!str(fp)) return null;
    const native = await reopenImportNative(fp as string).catch(() => undefined);
    return native ?? reopenImport(fp as string);
  });
  handle(IPC.readImport, async (_e, handleId: unknown, offset: unknown, max: unknown) => {
    if (!str(handleId, 40) || typeof offset !== "number" || typeof max !== "number" || offset < 0) return { ok: false, error: "Bad request." };
    const n = Math.max(1, Math.min(200, max));
    try {
      // The helper gone mid-import: the TypeScript reader picks the same source up (both share import-sources.json).
      if (isNative(handleId as string)) return (await readImportNative(handleId as string, offset, n)) ?? readImport(handleId as string, offset, n);
      return readImport(handleId as string, offset, n);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Reading the file failed." };
    }
  });
  handle(IPC.beginExport, async (e, format: unknown) => {
    if (format !== "mbox" && format !== "zip") return null;
    const native = await beginExportNative(winOf(e), format);
    return native !== undefined ? native : beginExport(winOf(e), format);
  });
  handle(IPC.writeExport, async (_e, handleId: unknown, items: unknown) => {
    if (!str(handleId, 40) || !Array.isArray(items)) return { ok: false, written: 0, error: "Bad request." };
    if (!isNative(handleId as string)) return writeExport(handleId as string, items);
    return (await writeExportNative(handleId as string, items).catch((err: unknown) => ({ ok: false, written: 0, error: err instanceof Error ? err.message : "Export failed." }))) ?? { ok: false, written: 0, error: "The export stopped. Try again." };
  });
  handle(IPC.finishExport, async (_e, handleId: unknown, cancel: unknown) => {
    if (!str(handleId, 40)) return { ok: false };
    if (!isNative(handleId as string)) return finishExport(handleId as string, cancel === true);
    return (await finishExportNative(handleId as string, cancel === true).catch(() => undefined)) ?? { ok: false };
  });
  on(IPC.showInFolder, (_e, path: unknown) => {
    if (str(path, 4096)) showInFolder(path as string);
  });
  handle(IPC.printPdf, (e, html: unknown, name: unknown) => (typeof html === "string" && str(name, 300) ? saveAsPdf(winOf(e), html, name as string) : { ok: false, error: "Bad request." }));
  handle(IPC.printPaper, (_e, html: unknown) => (typeof html === "string" ? printPaper(html) : { ok: false, error: "Bad request." }));
}

// --no-helper-mcp keeps the old in-Electron server (used by the benchmark to compare).
const nativeMcp = MCP_MODE && !process.argv.includes("--no-helper-mcp") ? helperPath() : null;
if (MCP_MODE && nativeMcp) {
  // `EchoMail --mcp` from older agent configs: become the native helper instead of keeping Chromium alive.
  const execve = (process as unknown as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (execve && process.platform !== "win32") execve(nativeMcp, [nativeMcp, "mcp"], process.env);
  const p = spawn(nativeMcp, ["mcp"], { stdio: "inherit", windowsHide: true });
  p.on("exit", (code) => app.exit(code ?? 0));
} else if (MCP_MODE) {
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
} else if (!app.requestSingleInstanceLock()) {
  // A second launch focuses the running app instead of starting another copy (and another helper, tray, shortcut).
  app.quit();
} else {
  initLifecycle();
  app.whenReady().then(() => {
  if (benchEnabled() && benchToken()) setSession(benchToken()!);
  bootMark("whenReady");
  // The window first: its renderer process starts while the rest of main is set up. Everything below runs in this
  // same tick, so it's all in place before the page can send its first request.
  const win = createWindow(openedAtLogin());
  bootMark("windowCreated");
  if (benchEnabled()) {
    benchExtraPids(() => [helperPid()].filter((x): x is number => !!x));
    runBench(win);
  }
  // Opening EchoMail again (launcher, dock, taskbar) shows the running window: no second copy, no cold start.
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else reveal(mainWindow);
  });
  // Deny every permission request (camera, notifications prompt, geolocation…) unless we add one deliberately.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // No dictionary download or Hunspell until someone writes: most launches are for reading.
  session.defaultSession.setSpellCheckerEnabled(false);
  handleImageScheme();
  registerIpc();
  getSession(); // read the token while the renderer process starts, so the preload gets it without waiting
  prewarmBootCache(); // read tiny gzipped boot snapshot in parallel so inbox rows paint without waiting on helper/network
  preconnectConvex();
  initHelper(); // registers quit hook only; helper starts lazily if offline KV / echoblob / native import needs it
  setImmediate(() => {
    initDragCleanup();
    setupQuickAlias(() => mainWindow);
    void stabilizeInstall(helperPath()); // keep the MCP, launcher and desktop paths current for this install
    refreshOpenAtLogin();
  });
  app.on("activate", () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else reveal(mainWindow);
  });
  });
}

app.on("web-contents-created", (_e, contents) => lockDown(contents));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !MCP_MODE) app.quit();
});
