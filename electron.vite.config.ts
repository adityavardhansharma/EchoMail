import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { loadEnv, type Plugin } from "vite";
// @ts-expect-error plain .mjs build script, no types
import { licensesPlugin } from "./scripts/licenses.mjs";

/**
 * Production-only CSP (dev needs Vite's inline preamble). Convex and our private storage are the only network peers.
 * Mail bodies render in sandboxed srcdoc frames, which inherit this policy: remote images only via the echoimg: proxy.
 */
function contentSecurityPolicy(): Plugin {
  let convexHttps = "https://*.convex.cloud";
  let convexWss = "wss://*.convex.cloud";
  let edgeOrigin = "";
  try {
    if (process.env.RENDERER_VITE_CONVEX_URL) {
      const host = new URL(process.env.RENDERER_VITE_CONVEX_URL).hostname;
      convexHttps = `https://${host}`;
      convexWss = `wss://${host}`;
    }
  } catch {
    /* keep wildcard fallback */
  }
  try {
    if (process.env.RENDERER_VITE_EDGE_BLOB_URL) {
      edgeOrigin = ` ${new URL(process.env.RENDERER_VITE_EDGE_BLOB_URL).origin}`;
    }
  } catch {
    /* ignore invalid optional URL */
  }
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: echoimg: echoblob:${edgeOrigin} https://*.workers.dev https://*.r2.cloudflarestorage.com ${convexHttps} http://127.0.0.1:*`,
    `connect-src 'self' echoblob:${edgeOrigin} https://*.workers.dev ${convexHttps} ${convexWss} https://*.convex.site https://*.r2.cloudflarestorage.com http://127.0.0.1:* ws://127.0.0.1:*`,
    "frame-src 'self' about:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "echomail-csp",
    apply: "build",
    transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`),
  };
}

/** The Convex deployment the app talks to, baked into the MCP server as its default. */
function convexUrl(mode: string): string {
  return process.env.RENDERER_VITE_CONVEX_URL ?? loadEnv(mode, resolve("."), ["RENDERER_VITE_", "VITE_"]).RENDERER_VITE_CONVEX_URL ?? loadEnv(mode, resolve("."), "VITE_").VITE_CONVEX_URL ?? "";
}

export default defineConfig(({ mode }) => ({
  main: {
    define: { __ECHOMAIL_CONVEX_URL__: JSON.stringify(convexUrl(mode)) },
    plugins: [licensesPlugin("main")],
    // index: the app. mcp: the MCP server for AI agents, runnable with plain Node (`pnpm mcp`).
    // Dependencies are bundled in, so the package ships no node_modules (the asar was 69 MB of them, mostly the
    // Convex CLI's esbuild and prettier, for ~1 MB of code actually used). Their licenses: scripts/licenses.mjs.
    build: { externalizeDeps: false, rollupOptions: { input: { index: resolve("src/main/index.ts"), mcp: resolve("src/mcp/cli.ts") } } },
  },
  preload: {
    plugins: [licensesPlugin("preload")],
    build: {
      rollupOptions: {
        input: { index: resolve("src/preload/index.ts") },
        // Sandboxed preloads must be CommonJS.
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    envDir: resolve("."),
    envPrefix: ["RENDERER_VITE_", "VITE_"],
    resolve: { alias: { "@": resolve("src/renderer/src") } },
    plugins: [react(), tailwindcss(), contentSecurityPolicy(), licensesPlugin("renderer")],
    // electron-vite leaves the renderer unminified by default; minify JS and CSS (Vite's built-in minifier).
    build: { minify: true, rollupOptions: { input: { index: resolve("src/renderer/index.html"), compose: resolve("src/renderer/compose.html") } } },
  },
}));
