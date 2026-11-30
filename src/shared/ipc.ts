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
} as const;
