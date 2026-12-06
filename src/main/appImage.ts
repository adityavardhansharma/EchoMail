// Linux AppImage: keep every path that something else points at stable across updates.
//
// An AppImage runs from a temporary mount that changes every launch, and a downloaded update can arrive under a new
// file name. Anything outside the app that points into it (an AI agent's MCP config, the desktop launcher, a
// terminal) broke on every update and had to be set up again. At each launch, in the background:
// - the native helper is copied to a fixed path in userData (bin/echomail-helper): MCP configs point there, and it
//   always matches the running version. Replaced by rename, so an agent using the old copy isn't disturbed;
// - ~/.local/bin/echomail links to the running AppImage, a launcher path that survives updates;
// - EchoMail's own desktop entry is pointed at the running AppImage when the file it names is gone.
// Packaged .deb / pacman installs live at a fixed path already; stabilizeInstall clears what an AppImage left behind.
import { app } from "electron";
import { chmod, copyFile, lstat, mkdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const isAppImage = () => process.platform === "linux" && !!process.env.APPIMAGE;

/** Where MCP configs point for the helper (stable across updates). */
export const stableHelperPath = () => join(app.getPath("userData"), "bin", "echomail-helper");
/** A launcher path for the app itself (stable across updates). */
export const stableLauncherPath = () => join(homedir(), ".local", "bin", "echomail");

const exists = (p: string) => stat(p).then(() => true, () => false);

/** Copies `from` to `to` when it differs, via a temp file and a rename (atomic; a running copy keeps working). */
async function syncCopy(from: string, to: string): Promise<void> {
  const [a, b] = await Promise.all([stat(from), stat(to).catch(() => null)]);
  if (b && b.size === a.size && b.mtimeMs >= a.mtimeMs) return;
  await mkdir(dirname(to), { recursive: true });
  const tmp = `${to}.new-${process.pid}`;
  await copyFile(from, tmp);
  await chmod(tmp, 0o755);
  await rename(tmp, to);
}

/** Points ~/.local/bin/echomail at the running AppImage, without touching anything there that isn't ours. */
async function syncLauncher(appImage: string): Promise<void> {
  const link = stableLauncherPath();
  const cur = await lstat(link).catch(() => null);
  if (cur && !cur.isSymbolicLink()) return; // someone else's file
  if (cur && (await readlink(link).catch(() => "")) === appImage) return;
  await mkdir(dirname(link), { recursive: true });
  const tmp = `${link}.new-${process.pid}`;
  await rm(tmp, { force: true });
  await symlink(appImage, tmp);
  await rename(tmp, link);
}

/** Repoints EchoMail's desktop entry when the AppImage it launches no longer exists (moved, or replaced by an update). */
async function syncDesktopEntry(appImage: string): Promise<void> {
  const file = join(homedir(), ".local", "share", "applications", "echomail.desktop");
  const text = await readFile(file, "utf8").catch(() => null);
  if (!text) return;
  const m = /^Exec=("?)([^"\s]+\.AppImage)\1(.*)$/m.exec(text);
  if (!m || m[2] === appImage || (await exists(m[2]))) return;
  const next = text.replace(m[0], `Exec=${m[1]}${appImage}${m[1]}${m[3]}`).replace(/^X-AppImage-Version=.*$/m, `X-AppImage-Version=${app.getVersion()}`);
  await writeFile(file, next);
}

/** Runs once per launch, off the startup path. Every step is best effort. */
export async function stabilizeAppImage(helperBin: string | null): Promise<void> {
  const appImage = process.env.APPIMAGE;
  if (!isAppImage() || !appImage) return;
  await Promise.all([
    helperBin ? syncCopy(helperBin, stableHelperPath()).catch(() => undefined) : undefined,
    syncLauncher(appImage).catch(() => undefined),
    syncDesktopEntry(appImage).catch(() => undefined),
  ]);
}

/** True when `p` is a path to an AppImage that no longer exists. */
const goneAppImage = async (p: string) => /\.AppImage$/i.test(p) && !(await exists(p));

/**
 * After moving from the AppImage to a package (pacman, deb), the AppImage's leftovers point at a file that's gone:
 * the per-user desktop entry (which hides the package's own entry of the same name) and ~/.local/bin/echomail.
 * Removed only when they name a missing AppImage, so a user's own edits and a still-present AppImage are left alone.
 */
async function cleanAppImageLeftovers(): Promise<void> {
  const entry = join(homedir(), ".local", "share", "applications", "echomail.desktop");
  const text = await readFile(entry, "utf8").catch(() => null);
  const m = text ? /^Exec=("?)([^"\s]+)\1/m.exec(text) : null;
  if (m && (await goneAppImage(m[2]))) await rm(entry, { force: true });
  const link = stableLauncherPath();
  const cur = await lstat(link).catch(() => null);
  if (cur?.isSymbolicLink() && (await goneAppImage(await readlink(link).catch(() => "")))) await rm(link, { force: true });
}

/**
 * Runs once per launch, off the startup path, for every kind of install. The AppImage keeps its paths stable;
 * any other install keeps the helper copy that agents' MCP configs may point at (from an earlier AppImage) current,
 * and on Linux clears the AppImage's leftovers.
 */
export async function stabilizeInstall(helperBin: string | null): Promise<void> {
  if (isAppImage()) return stabilizeAppImage(helperBin);
  if (!app.isPackaged) return;
  await Promise.all([
    helperBin && (await exists(stableHelperPath())) ? syncCopy(helperBin, stableHelperPath()).catch(() => undefined) : undefined,
    process.platform === "linux" ? cleanAppImageLeftovers().catch(() => undefined) : undefined,
  ]);
}
