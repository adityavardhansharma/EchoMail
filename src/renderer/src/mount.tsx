// What every window shares: fonts and styles, the Convex client and the providers. main.tsx (the mail window) and
// compose.tsx (a pop-out draft) each mount their own app with it, so neither loads the other's code.
import "./fonts.css";
import "./styles.css";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ConvexQueryCacheProvider } from "convex-helpers/react/cache";
import { SessionProvider } from "./lib/session";
import { OfflineProvider } from "./lib/offline";
import { bootMark } from "./lib/boot";

const url = (import.meta.env.RENDERER_VITE_CONVEX_URL ?? import.meta.env.VITE_CONVEX_URL) as string | undefined;

// Created as this module runs, so the WebSocket opens before React renders anything.
const convex = url ? new ConvexReactClient(url) : null;
if (convex) {
  const stop = convex.subscribeToConnectionState((s) => {
    if (!s.isWebSocketConnected) return;
    bootMark("wsConnected");
    queueMicrotask(stop);
  });
}

export function mount(app: ReactNode): void {
  const root = createRoot(document.getElementById("root")!);
  if (!convex) {
    root.render(
      <div style={{ padding: 40, fontSize: 14 }}>
        This build has no Convex URL. Run <code>pnpm convex:dev</code> once, then <code>pnpm dev</code>.
      </div>,
    );
    return;
  }
  root.render(
    <StrictMode>
      <ConvexProvider client={convex}>
        {/* Queries stay subscribed briefly after they're left (90s, max 20): going back is a local render without
            pinning dozens of idle server subscriptions. Immutable bodies are fetched once, never subscribed here. */}
        <ConvexQueryCacheProvider expiration={90_000} maxIdleEntries={20}>
          <OfflineProvider>
            <SessionProvider>{app}</SessionProvider>
          </OfflineProvider>
        </ConvexQueryCacheProvider>
      </ConvexProvider>
    </StrictMode>,
  );
}
