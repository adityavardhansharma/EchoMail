// `node out/main/mcp.js`: the MCP server without Electron (development, or any machine with Node 22+).
import { runStdio } from "./run";

runStdio()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
