// The quick alias: Ctrl+Shift+A from any app, or New alias in the tray menu.
// Brings EchoMail forward and asks the window to open the quick alias sheet.
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from "electron";
import { IPC } from "../shared/ipc";
import { reveal } from "./lifecycle";
import * as icons from "./trayIcons";

export const QUICK_ALIAS_ACCELERATOR = "CommandOrControl+Shift+A";
let tray: Tray | null = null;

/** The app logo (Windows, Linux) or its one-colour template (macOS, tinted by the menu bar), at 1x and 2x. */
function trayIcon() {
  const mac = process.platform === "darwin";
  const img = nativeImage.createEmpty();
  img.addRepresentation({ scaleFactor: 1, buffer: Buffer.from(mac ? icons.template1x : icons.color1x, "base64") });
  img.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(mac ? icons.template2x : icons.color2x, "base64") });
  if (mac) img.setTemplateImage(true);
  return img;
}

export function setupQuickAlias(getWindow: () => BrowserWindow | null) {
  const trigger = () => {
    const w = getWindow();
    if (!w) return;
    reveal(w);
    w.webContents.send(IPC.quickAlias);
  };
  // Another app may already own the shortcut; the tray and the in-app key still work.
  try {
    globalShortcut.register(QUICK_ALIAS_ACCELERATOR, trigger);
  } catch {
    /* ignore */
  }
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip("EchoMail");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "New alias", accelerator: QUICK_ALIAS_ACCELERATOR, click: trigger },
        { label: "Open EchoMail", click: () => reveal(getWindow()) },
        { type: "separator" },
        { label: "Quit EchoMail", accelerator: process.platform === "darwin" ? "Command+Q" : "Control+Q", click: () => app.quit() },
      ]),
    );
    tray.on("click", () => reveal(getWindow()));
  } catch {
    /* no system tray on this desktop */
  }
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
