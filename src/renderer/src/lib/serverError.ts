/**
 * A message for an action/mutation that threw instead of returning `{ ok: false }`: the server was unreachable,
 * or it's running a different version of EchoMail than this app (unknown function or arguments).
 */
export function serverProblem(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/fetch|network|connection|websocket|offline/i.test(m)) return "Can't reach EchoMail's server. Check your connection and try again.";
  return "EchoMail's server couldn't handle that request. It may be updating, so try again in a minute or update the app.";
}
