/** Everything the renderer may ask of the main process. Kept narrow on purpose. */
export type OAuthResult =
  | { ok: true; code: string; codeVerifier: string; redirectUri: string }
  | { ok: false; error: string };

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
  };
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
  };
  /** Ctrl+Shift+A from anywhere, or New alias in the tray menu. */
  onQuickAlias(cb: () => void): () => void;
  /** URL scheme that proxies remote images (no cookies, no referrer). */
  imageProxy: string;
}

export const IPC = {
  minimize: "win:minimize",
  toggleMaximize: "win:toggle-maximize",
  close: "win:close",
  sessionGet: "session:get",
  sessionSet: "session:set",
  sessionClear: "session:clear",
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
} as const;
