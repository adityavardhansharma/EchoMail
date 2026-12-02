// The only way the MCP server reaches EchoMail: one Convex action, `agent.call`, with the agent key.
// Permissions, limits, the activity log and undo all live behind it in Convex.
import { ConvexHttpClient } from "convex/browser";
import { randomUUID } from "node:crypto";
import { api } from "../../convex/_generated/api";

export class GatewayError extends Error {}

export type Gateway = {
  runId: string;
  call: <T = unknown>(op: string, args?: Record<string, unknown>) => Promise<T>;
};

export function createGateway(opts: { convexUrl: string; agentKey: string; runId?: string }): Gateway {
  const client = new ConvexHttpClient(opts.convexUrl, { skipConvexDeploymentUrlCheck: true, logger: false });
  const runId = opts.runId?.trim().slice(0, 100) || randomUUID();
  return {
    runId,
    call: async <T>(op: string, args: Record<string, unknown> = {}): Promise<T> => {
      let r: { ok: true; data: unknown } | { ok: false; error: string };
      try {
        r = await client.action(api.agent.call, { agentKey: opts.agentKey, op, args, runId });
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        throw new GatewayError(/fetch failed|ECONNREFUSED|ENOTFOUND/i.test(m) ? `Can't reach EchoMail's server at ${opts.convexUrl}. Check the connection or ECHOMAIL_CONVEX_URL.` : m.split("\n")[0]);
      }
      if (!r.ok) throw new GatewayError(r.error);
      return r.data as T;
    },
  };
}
