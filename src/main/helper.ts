// The native helper (helper/, Go): blob cache, image proxy, downloads, offline store and mail files.
// Electron talks to it over a private socket (a 0600 unix socket; loopback with a token on Windows). If it isn't
// there or keeps crashing, callers get `null` and fall back to the in-process TypeScript paths.
import { app, safeStorage } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { bootMark } from "./bench";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { Agent, request, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { currentDeployment } from "./sessionStore";

declare const __ECHOMAIL_CONVEX_URL__: string;

const EXE = process.platform === "win32" ? "echomail-helper.exe" : "echomail-helper";

/** Where the helper binary is: next to the app when packaged, helper/bin when developing. */
export function helperPath(): string | null {
  const candidates = app.isPackaged ? [join(process.resourcesPath, "bin", EXE)] : [join(app.getAppPath(), "helper", "bin", EXE)];
  return candidates.find((p) => existsSync(p)) ?? null;
}

type Conn = { network: "unix" | "tcp"; addr: string; token: string };

let child: ChildProcess | null = null;
let conn: Conn | null = null;
let starting: Promise<Conn | null> | null = null;
let failures = 0;
/** Reused connections to the helper (image, blob and kv requests come in bursts). Replaced when it restarts. */
let agent = new Agent({ keepAlive: true, maxSockets: 16 });
let stopping = false;

/**
 * One random key per deployment for everything the helper writes to disk, itself kept in the OS keychain. Uses the
 * async keychain calls: on Linux they're D-Bus round trips, and the main process has a page to serve meanwhile.
 */
async function cacheKey(): Promise<string | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable().catch(() => false))) return null;
  const file = join(app.getPath("userData"), `cache-key-${currentDeployment()}.bin`);
  try {
    const sealed = await readFile(file).catch(() => null);
    if (sealed) return (await safeStorage.decryptStringAsync(sealed)).result;
  } catch {
    /* unreadable (keychain changed): start a new cache below */
  }
  const key = randomBytes(32).toString("base64");
  await writeFile(file, await safeStorage.encryptStringAsync(key), { mode: 0o600 });
  await rm(cacheDir(), { recursive: true, force: true }); // anything there was sealed with a key we no longer have
  return key;
}

const cacheDir = () => join(app.getPath("userData"), `cache-${currentDeployment()}`);

function storageHosts(): string[] {
  return ((import.meta.env.MAIN_VITE_STORAGE_HOSTS as string | undefined) ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function start(): Promise<Conn | null> {
  const bin = helperPath();
  const key = bin ? await cacheKey() : null;
  const convexUrl = typeof __ECHOMAIL_CONVEX_URL__ === "string" ? __ECHOMAIL_CONVEX_URL__ : "";
  if (!bin || !key || !convexUrl || failures >= 5) return Promise.resolve(null);
  const token = randomBytes(32).toString("hex");
  const runDir = join(app.getPath("userData"), "run");
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  // Unix socket paths are limited to ~104 bytes; fall back to loopback if userData is deep.
  let socket = process.platform === "win32" ? "" : join(runDir, `helper-${process.pid}.sock`);
  if (socket.length > 100) socket = "";
  const config = {
    socket,
    token,
    cacheDir: cacheDir(),
    dragDir: join(app.getPath("temp"), "echomail-drag"),
    stateDir: app.getPath("userData"), // import-sources.json lives here, shared with the TypeScript fallback
    key,
    convexUrl,
    // Tightly bounded LRU disk cache (80 MiB total max; Edge/R2 serves misses directly without hoarding disk).
    maxBlobBytes: 48 * 1024 * 1024,
    maxImgBytes: 32 * 1024 * 1024,
    storageHosts: storageHosts(),
    allowLoopbackStorage: !app.isPackaged,
  };
  return new Promise((resolve) => {
    const p = spawn(bin, ["serve"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child = p;
    let settled = false;
    const done = (c: Conn | null) => {
      if (settled) return;
      settled = true;
      resolve(c);
    };
    const timer = setTimeout(() => {
      p.kill();
      done(null);
    }, 5_000);
    p.stderr?.on("data", (d: Buffer) => process.stderr.write(`[helper] ${d}`));
    createInterface({ input: p.stdout! }).once("line", (line) => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(line) as { ready: boolean; network?: "unix" | "tcp"; addr?: string; error?: string };
        if (r.ready && r.network && r.addr) {
          failures = 0;
          bootMark("helperReady");
          done({ network: r.network, addr: r.addr, token });
        } else {
          console.error(`[helper] ${r.error ?? "didn't start"}`);
          done(null);
        }
      } catch {
        done(null);
      }
    });
    p.on("exit", () => {
      clearTimeout(timer);
      if (child === p) {
        child = null;
        conn = null;
        agent.destroy();
        agent = new Agent({ keepAlive: true, maxSockets: 16 });
      }
      done(null);
      if (!stopping) failures++;
    });
    p.stdin!.write(`${JSON.stringify(config)}\n`); // stdin stays open: the helper exits when we do
  });
}

/** The running helper, starting it on first use (and again after a crash, a few times). */
export async function helper(): Promise<Conn | null> {
  if (conn) return conn;
  if (!starting)
    starting = start().then((c) => {
      conn = c;
      starting = null;
      return c;
    });
  return starting;
}

/** Registers cleanup without eagerly spawning the helper; it starts lazily on first actual use. */
export function initHelper(): void {
  app.on("will-quit", stopHelper);
}

/** True when the helper daemon is already running (avoids waking it solely for optional caches). */
export const isHelperRunning = (): boolean => conn !== null;

/** The helper's process id while it runs (the benchmark counts its memory). */
export const helperPid = (): number | null => child?.pid ?? null;

/**
 * After sign-out: wipe the helper's stores, stop it and destroy its key, so the next start seals everything under a
 * new key. Anything a wipe could miss (a file being written, a crash mid-delete) can no longer be read.
 */
export async function forgetCache(): Promise<void> {
  const r = await helperRequest("DELETE", "/v1/cache");
  r?.body.resume();
  const p = child;
  stopHelper();
  if (p && p.exitCode === null) await new Promise((res) => p.once("exit", res));
  stopping = false; // a deliberate stop, not a crash: the next use starts it again
  failures = 0;
  conn = null;
  await rm(join(app.getPath("userData"), `cache-key-${currentDeployment()}.bin`), { force: true });
}

export function stopHelper(): void {
  stopping = true;
  child?.stdin?.end();
  child?.kill();
}

export type HelperResponse = { status: number; headers: IncomingMessage["headers"]; body: IncomingMessage };

/** One HTTP request to the helper. `session` is the app's session token when the helper must call Convex. */
export async function helperRequest(
  method: string,
  path: string,
  opts: { session?: string | null; json?: unknown; body?: Buffer; signal?: AbortSignal } = {},
): Promise<HelperResponse | null> {
  const c = await helper();
  if (!c) return null;
  const payload = opts.json !== undefined ? Buffer.from(JSON.stringify(opts.json)) : opts.body;
  const headers: Record<string, string> = { "X-Echo-Token": c.token };
  if (opts.session) headers["X-Echo-Session"] = opts.session;
  if (payload) {
    headers["Content-Type"] = opts.json !== undefined ? "application/json" : "application/octet-stream";
    headers["Content-Length"] = String(payload.length);
  }
  const target = c.network === "unix" ? { socketPath: c.addr } : { host: c.addr.split(":")[0], port: Number(c.addr.split(":").pop()) };
  return new Promise((resolve) => {
    const req = request({ ...target, agent, method, path, headers, signal: opts.signal }, (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }));
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

export async function helperJson<T>(method: string, path: string, opts: Parameters<typeof helperRequest>[2] = {}): Promise<{ status: number; value: T } | null> {
  const r = await helperRequest(method, path, opts);
  if (!r) return null;
  const chunks: Buffer[] = [];
  for await (const c of r.body) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return { status: r.status, value: (text ? JSON.parse(text) : null) as T };
  } catch {
    return { status: r.status, value: null as T };
  }
}

/** A streamed helper response as a fetch Response (for protocol handlers). */
export function toResponse(r: HelperResponse, extra: Record<string, string> = {}): Response {
  const h = new Headers();
  for (const name of ["content-type", "content-length", "cache-control", "x-content-type-options", "content-security-policy", "x-echo-cache"]) {
    const v = r.headers[name];
    if (typeof v === "string") h.set(name, v);
  }
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(r.status === 204 ? null : (Readable.toWeb(r.body) as ReadableStream), { status: r.status, headers: h });
}

