import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { SessionProvider } from "./lib/session";
import { OfflineProvider } from "./lib/offline";
import { App } from "./App";

if (import.meta.env.DEV) {
  const { installDevBridge } = await import("./lib/devBridge");
  installDevBridge();
}

const url = (import.meta.env.RENDERER_VITE_CONVEX_URL ?? import.meta.env.VITE_CONVEX_URL) as string | undefined;

const root = createRoot(document.getElementById("root")!);
if (!url) {
  root.render(
    <div style={{ padding: 40, fontSize: 14 }}>
      This build has no Convex URL. Run <code>pnpm convex:dev</code> once, then <code>pnpm dev</code>.
    </div>,
  );
} else {
  const convex = new ConvexReactClient(url);
  root.render(
    <StrictMode>
      <ConvexProvider client={convex}>
        <OfflineProvider>
          <SessionProvider>
            <App />
          </SessionProvider>
        </OfflineProvider>
      </ConvexProvider>
    </StrictMode>,
  );
}
