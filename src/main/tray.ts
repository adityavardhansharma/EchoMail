// The quick alias: Ctrl+Shift+A from any app, or New alias in the tray menu.
// Brings EchoMail forward and asks the window to open the quick alias sheet.
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from "electron";
import { IPC } from "../shared/ipc";

export const QUICK_ALIAS_ACCELERATOR = "CommandOrControl+Shift+A";
let tray: Tray | null = null;

function trayIcon() {
  // 16×16 ring drawn in memory (BGRA), matching the EchoMail mark.
  const size = 16;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      const on = (d > 5.2 && d < 7) || d < 2;
      px.writeUInt32LE(on ? 0xffededef : 0x00000000, (y * size + x) * 4);
    }
  return nativeImage.createFromBitmap(px, { width: size, height: size });
}

export function setupQuickAlias(getWindow: () => BrowserWindow | null) {
  const trigger = () => {
    const w = getWindow();
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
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
        { label: "Open EchoMail", click: () => getWindow()?.show() },
        { type: "separator" },
        { label: "Quit", click: () => app.quit() },
      ]),
    );
    tray.on("click", () => getWindow()?.show());
  } catch {
    /* no system tray on this desktop */
  }
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
