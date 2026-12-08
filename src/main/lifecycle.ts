// Staying open: closing the main window hides it, so opening EchoMail again is instant instead of a cold start.
//
// Only a real quit ends the app: Quit in the tray menu, Ctrl/Cmd+Q, logging out or shutting down. Per platform:
// - macOS: the usual Mac behaviour (the app stays in the Dock and menu bar; clicking the Dock icon brings it back).
// - Windows: the window goes to the notification area, quietly (no "still running" notice).
// - Linux: the window goes to the tray when the desktop has one (waybar, KDE, XFCE, GNOME with AppIndicator).
//   Without a tray (plain GNOME) closing quits as before: a hidden window nobody can find is worse than a slow start.
// People who don't want it turn off "Keep running when closed"; "Open at login" starts it hidden in the background.
import { app, BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import { IPC } from "../shared/ipc";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type AppPrefs = { keepRunning: boolean; openAtLogin: boolean };
type Stored = AppPrefs;

const DEFAULTS: Stored = { keepRunning: true, openAtLogin: false };
const prefsFile = () => join(app.getPath("userData"), "app-prefs.json");

let prefs: Stored | null = null;
function load(): Stored {
  if (prefs) return prefs;
  try {
    const raw = existsSync(prefsFile()) ? (JSON.parse(readFileSync(prefsFile(), "utf8")) as Partial<Stored>) : {};
    prefs = {
      keepRunning: typeof raw.keepRunning === "boolean" ? raw.keepRunning : DEFAULTS.keepRunning,
      openAtLogin: typeof raw.openAtLogin === "boolean" ? raw.openAtLogin : DEFAULTS.openAtLogin,
    };
  } catch {
    prefs = { ...DEFAULTS };
  }
  return prefs;
}
function save(next: Stored): void {
  prefs = next;
  try {
    writeFileSync(prefsFile(), JSON.stringify(next));
  } catch {
    /* best effort: the in-memory value still applies this run */
  }
}

/** True once a real quit has started: windows may close for good. */
let quitting = false;
export const isQuitting = () => quitting;

/** Started with --hidden (Open at login): stay in the background until opened. */
export const startHidden = () => process.argv.includes("--hidden");

/**
 * Whether the desktop shows tray icons. Linux trays are StatusNotifierItem hosts registered on the session bus;
 * Electron can't tell whether one exists, so ask D-Bus. Unknown (no dbus-send) falls back to the desktop's name.
 */
export function hasTray(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(true);
  const byDesktop = () => !/gnome|unity|pantheon/i.test(process.env.XDG_CURRENT_DESKTOP ?? "");
  return new Promise((resolve) => {
    execFile(
      "dbus-send",
      ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.NameHasOwner", "string:org.kde.StatusNotifierWatcher"],
      { timeout: 1000 },
      (err, out) => resolve(err ? byDesktop() : /boolean true/.test(out)),
    );
  });
}

const TRAY_SLEEP_MS = 30_000;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let sleeping = false;

function scheduleSleep(win: BrowserWindow): void {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    if (win.isDestroyed() || win.isVisible()) return;
    sleeping = true;
    win.webContents.send(IPC.windowSleep, true);
  }, TRAY_SLEEP_MS);
}

function wakeFromSleep(win: BrowserWindow): void {
  if (sleepTimer) {
    clearTimeout(sleepTimer);
    sleepTimer = null;
  }
  if (sleeping && !win.isDestroyed()) {
    sleeping = false;
    win.webContents.send(IPC.windowSleep, false);
  }
}

/** Brings a hidden or minimized window back. */
export function reveal(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return;
  wakeFromSleep(win);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Closing the main window hides it, unless a real quit is under way or staying open is off (or has nowhere to go). */
export function keepOnClose(win: BrowserWindow): void {
  win.on("hide", () => scheduleSleep(win));
  win.on("show", () => wakeFromSleep(win));
  win.on("close", (e) => {
    if (quitting || !load().keepRunning) return;
    if (process.platform === "darwin") {
      e.preventDefault();
      if (win.isFullScreen()) {
        win.once("leave-full-screen", () => win.hide());
        win.setFullScreen(false);
      } else win.hide();
      return;
    }
    e.preventDefault();
    void hasTray().then((tray) => {
      if (win.isDestroyed()) return;
      if (!tray) {
        quitting = true;
        app.quit();
        return;
      }
      win.hide();
    });
  });
  // Windows logging off: let the window go so the session can end.
  win.on("session-end", () => {
    quitting = true;
  });
}

/** Ctrl+Q quits on Windows and Linux (the window has no menu bar; macOS has Cmd+Q in its app menu). */
export function quitShortcut(contents: Electron.WebContents): void {
  if (process.platform === "darwin") return;
  contents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && input.control && !input.alt && !input.shift && !input.meta && input.key.toLowerCase() === "q") {
      e.preventDefault();
      app.quit();
    }
  });
}

export function initLifecycle(): void {
  app.on("before-quit", () => {
    quitting = true;
  });
}

/** The command that starts this install: the AppImage file itself when it is one, else the executable. */
function launcher(): string {
  return process.env.APPIMAGE || process.execPath;
}

/** Linux autostart is a desktop entry in ~/.config/autostart (XDG), honoured by every desktop and by Hyprland via uwsm/dex. */
const autostartFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", "echomail.desktop");

async function applyOpenAtLogin(on: boolean): Promise<void> {
  if (process.platform === "linux") {
    if (!on) return void (await rm(autostartFile(), { force: true }));
    await mkdir(join(autostartFile(), ".."), { recursive: true });
    const exec = `"${launcher().replace(/(["\\`$])/g, "\\$1")}" --hidden`;
    await writeFile(autostartFile(), `[Desktop Entry]\nType=Application\nName=EchoMail\nExec=${exec}\nIcon=echomail\nTerminal=false\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`);
    return;
  }
  // macOS ignores args; it reports wasOpenedAtLogin instead (see openedAtLogin).
  app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"], path: process.execPath });
}

/** macOS login items can't pass --hidden; the app asks the system whether it was started at login instead. */
export function openedAtLogin(): boolean {
  if (startHidden()) return true;
  if (process.platform !== "darwin") return false;
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch {
    return false;
  }
}

export async function getPrefs(): Promise<AppPrefs & { tray: boolean; platform: string }> {
  const p = load();
  return { keepRunning: p.keepRunning, openAtLogin: p.openAtLogin, tray: await hasTray(), platform: process.platform };
}

export async function setPrefs(patch: Partial<AppPrefs>): Promise<boolean> {
  const p = load();
  const next = { ...p };
  if (typeof patch.keepRunning === "boolean") next.keepRunning = patch.keepRunning;
  if (typeof patch.openAtLogin === "boolean") {
    try {
      await applyOpenAtLogin(patch.openAtLogin);
      next.openAtLogin = patch.openAtLogin;
    } catch {
      return false;
    }
  }
  save(next);
  return true;
}

/** Keeps the login entry pointing at the current install (an AppImage moves, an update renames it). */
export function refreshOpenAtLogin(): void {
  if (load().openAtLogin) void applyOpenAtLogin(true).catch(() => undefined);
}
