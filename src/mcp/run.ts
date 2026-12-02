// Starts the MCP server on stdio. stdout carries the protocol, so nothing else may write to it: logs go to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGateway } from "./gateway";
import { createServer, VERSION } from "./server";

declare const __ECHOMAIL_CONVEX_URL__: string;

export function defaultConvexUrl(): string {
  return typeof __ECHOMAIL_CONVEX_URL__ === "string" ? __ECHOMAIL_CONVEX_URL__ : "";
}

/** Resolves when the client disconnects. Throws (with a readable message) when it can't start. */
export async function runStdio(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const agentKey = env.ECHOMAIL_AGENT_KEY?.trim();
  const convexUrl = (env.ECHOMAIL_CONVEX_URL?.trim() || defaultConvexUrl()).replace(/\/$/, "");
  if (!agentKey) throw new Error("ECHOMAIL_AGENT_KEY is not set. Create a key in EchoMail › Settings › Agents and put it in the agent's MCP config.");
  if (!convexUrl) throw new Error("ECHOMAIL_CONVEX_URL is not set and this build has no default.");

  // ECHOMAIL_RUN_ID groups several server processes into one session (for "undo everything this session did").
  const gw = createGateway({ convexUrl, agentKey, runId: env.ECHOMAIL_RUN_ID });
  const server = createServer(gw);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    process.stdin.on("end", () => resolve());
  });
  await server.connect(transport);
  console.error(`EchoMail MCP ${VERSION} ready (run ${gw.runId}).`);
  await closed;
  await server.close().catch(() => undefined);
}
