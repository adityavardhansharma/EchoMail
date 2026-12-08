/** Everything the renderer may ask of the main process. Kept narrow on purpose. */
export type OAuthResult =
  | { ok: true; code: string; codeVerifier: string; redirectUri: string }
  | { ok: false; error: string };

import type { ParsedMail } from "../../convex/lib/mime";

type A = { name?: string; address: string };

/** A file (or set of .eml files) picked for import. Paths stay in the main process. */
export type ImportSource = { handle: string; name: string; format: "mbox" | "eml"; size: number; fingerprint: string; count: number | null };
/** One parsed message as it crosses IPC. Attachments are base64. */
export type ImportedWire = Omit<ParsedMail, "unread"> & { system: string[]; unread?: boolean };
export type ImportChunk = { ok: true; messages: ImportedWire[]; failed: number; nextOffset: number; done: boolean } | { ok: false; error: string };
/** What exportActions.page returns per message: fields plus short-lived links to the body and files. */
export type ExportItemWire = {
  from: A;
  to: A[];
  cc: A[];
  bcc: A[];
  replyTo: A[];
  subject: string;
  date: number;
  messageId: string;
  inReplyTo?: string;
  references: string[];
  text: string;
  html: string | null;
  htmlUrl: string | null;
  attachments: { filename: string; contentType: string; contentId?: string; inline: boolean; url: string }[];
  keywords: string[];
};

/** What a pop-out compose window tells the main window, and what the main window asks it. */
export type ComposeEvent =
  | { type: "queued"; draftId: string; sendAt: number; kind: "undo" | "later" }
  | { type: "sent"; threadId: string }
  | { type: "open"; draftId: string };

/** `tray`: whether this desktop shows tray icons (without one, closing quits even when keepRunning is on). */
export type AppPrefsWire = { keepRunning: boolean; openAtLogin: boolean; tray: boolean; platform: string };

export interface EchoBridge {
  platform: string;
  device: string;
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
  };
  session: {
    get(): Promise<string | null>;
    set(token: string): Promise<boolean>;
    clear(): Promise<void>;
    deviceId(): Promise<string | null>;
    /** The stored token, read before the first render (undefined when unknown: then use get()). */
    initial: string | null | undefined;
  };
  /** Turns the spellchecker on (off at launch, so reading-only sessions never load it). */
  spellcheckOn(): void;
  /** How an AI agent app should start EchoMail's MCP server on this machine. */
  mcpCommand(): Promise<{ command: string; args: string[] }>;
  resend: {
    /** Opens Resend's consent screen in the system browser and waits for the loopback redirect. */
    connect(): Promise<OAuthResult>;
  };
  openExternal(url: string): void;
  copy(text: string): void;
  mail: {
    /** A desktop notification; clicking it opens the thread. */
    notify(n: { title: string; body: string; threadId: string }): void;
    /** Unread count on the dock / taskbar. */
    setBadge(count: number): void;
    onOpenThread(cb: (threadId: string) => void): () => void;
  };
  files: {
    /** Asks where to save, then downloads a signed storage link there. */
    saveAs(url: string, filename: string): Promise<{ ok: boolean; error?: string; path?: string }>;
    /** Downloads ahead of a drag; returns a token for startDrag. */
    prepareDrag(url: string, filename: string): Promise<string | null>;
    startDrag(token: string): void;
    /** Asks where to save, then streams the attachment there from the local cache (downloading it once). */
    saveAttachment(id: string, filename: string): Promise<{ ok: boolean; error?: string; path?: string }>;
    /** Like prepareDrag, by attachment id through the local cache. */
    prepareDragAttachment(id: string, filename: string): Promise<string | null>;
    /** Warms the local cache (bodies in storage, attachments) in the background. */
    prefetch(kind: "att" | "body", ids: string[]): void;
  };
  /** Phase 4: import and export, done locally. */
  mailFiles: {
    pickImport(): Promise<ImportSource | { error: string } | null>;
    reopenImport(fingerprint: string): Promise<ImportSource | null>;
    readImport(handle: string, offset: number, max: number): Promise<ImportChunk>;
    beginExport(format: "mbox" | "zip"): Promise<{ handle: string; path: string } | null>;
    writeExport(handle: string, items: ExportItemWire[]): Promise<{ ok: boolean; written: number; error?: string }>;
    finishExport(handle: string, cancel: boolean): Promise<{ ok: boolean; path?: string }>;
    showInFolder(path: string): void;
  };
  /** Print and Save as PDF for a finished, sanitized document. */
  print: {
    pdf(html: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }>;
    paper(html: string): Promise<{ ok: boolean; error?: string }>;
  };
  /** Pop-out compose: a draft in its own window, kept in sync through the draft itself. */
  compose: {
    /** Opens (or focuses) a window for this draft. */
    popOut(draftId: string): void;
    /** From a pop-out: put the draft back in the main window and close this one. */
    popIn(draftId: string): void;
    /** From a pop-out: tell the main window what happened (sent, queued with undo). */
    relay(e: ComposeEvent): void;
    onEvent(cb: (e: ComposeEvent) => void): () => void;
    /** Drafts currently open in their own windows. */
    onWindows(cb: (draftIds: string[]) => void): () => void;
  };
  /** Recent mail kept for reading offline: an encrypted snapshot in the main process. */
  offline: {
    read(): Promise<string | null>;
    /** False when there's no OS keychain to encrypt with: then nothing is kept. */
    write(json: string): Promise<boolean>;
    clear(): Promise<void>;
    /** Per-item encrypted store (the native helper). null when it isn't available: fall back to read/write. */
    kv: {
      available(): Promise<boolean>;
      get(ns: string, key: string): Promise<string | null>;
      put(ns: string, key: string, value: string): Promise<boolean>;
      del(ns: string, key: string): Promise<boolean>;
      list(ns: string): Promise<{ key: string; size: number; mtime: number }[]>;
      /** Every entry of a namespace with its value, in one call. */
      load(ns: string): Promise<{ key: string; mtime: number; value: string }[]>;
      clear(ns: string): Promise<boolean>;
    };
  };
  /** Tiny gzipped+encrypted boot snapshot in Main (pre-warmed alongside window creation for <400ms warm boot). */
  boot: {
    read(): Promise<string | null>;
    write(json: string): Promise<boolean>;
    clear(): Promise<void>;
  };
  /** Fired when the window hides to tray for >30s (true = trim RAM/iframes) and immediately on reveal (false). */
  onSleep(cb: (sleeping: boolean) => void): () => void;
  /** How this computer runs EchoMail: staying open when closed, opening at login. */
  appPrefs: {
    get(): Promise<AppPrefsWire>;
    set(patch: Partial<Pick<AppPrefsWire, "keepRunning" | "openAtLogin">>): Promise<boolean>;
  };
  /** Ctrl+Shift+A from anywhere, or New alias in the tray menu. */
  onQuickAlias(cb: () => void): () => void;
  /** URL scheme that proxies remote images (no cookies, no referrer). */
  imageProxy: string;
  /** Prefix for immutable mail content from the local cache: `${blobBase}att/<id>`, `${blobBase}body/<messageId>`. */
  blobBase: string;
}

export const IPC = {
  minimize: "win:minimize",
  toggleMaximize: "win:toggle-maximize",
  close: "win:close",
  sessionGet: "session:get",
  sessionSet: "session:set",
  sessionClear: "session:clear",
  deviceId: "session:device-id",
  mcpCommand: "mcp:command",
  resendConnect: "resend:connect",
  openExternal: "open-external",
  copy: "clipboard:copy",
  notify: "mail:notify",
  badge: "mail:badge",
  openThread: "mail:open-thread",
  saveAs: "files:save-as",
  prepareDrag: "files:prepare-drag",
  startDrag: "files:start-drag",
  quickAlias: "alias:quick",
  pickImport: "import:pick",
  reopenImport: "import:reopen",
  readImport: "import:read",
  beginExport: "export:begin",
  writeExport: "export:write",
  finishExport: "export:finish",
  showInFolder: "export:show",
  printPdf: "print:pdf",
  printPaper: "print:paper",
  composePopOut: "compose:pop-out",
  composePopIn: "compose:pop-in",
  composeRelay: "compose:relay",
  composeEvent: "compose:event",
  composeWindows: "compose:windows",
  cacheRead: "offline:read",
  cacheWrite: "offline:write",
  cacheClear: "offline:clear",
  sessionInitial: "session:initial",
  spellcheckOn: "spellcheck:on",
  saveAttachment: "files:save-attachment",
  prepareDragAttachment: "files:prepare-drag-attachment",
  prefetch: "files:prefetch",
  kvAvailable: "kv:available",
  kvGet: "kv:get",
  kvPut: "kv:put",
  kvDel: "kv:del",
  kvList: "kv:list",
  kvLoad: "kv:load",
  kvClear: "kv:clear",
  appPrefsGet: "app:prefs-get",
  appPrefsSet: "app:prefs-set",
  bootRead: "boot:read",
  bootWrite: "boot:write",
  bootClear: "boot:clear",
  windowSleep: "win:sleep",
} as const;
