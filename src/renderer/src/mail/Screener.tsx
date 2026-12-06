// First-time senders wait here: Y approve, N block, F into the Feed, R into Records.
import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { initials, plural, shortTime, who } from "../lib/format";
import { useKeys } from "../lib/keys";
import { useMail, type Kind, type ThreadRow } from "../lib/mail";
import { useThreadList } from "../lib/syncStore";
import { Button } from "../ui/kit";

type Group = { sender: string; name: string; rows: ThreadRow[] };

export function Screener({ onOpen }: { onOpen: (sender: string) => void }) {
  const { token, say, attempt } = useMail();
  // From the thread store, like every other list: screening a sender updates it without re-sending 200 rows.
  const list = useThreadList({ box: "screener" });
  const page = list.status === "LoadingFirstPage" ? undefined : { page: list.results.slice(0, 200) };
  const screen = useMutation(api.mail.screen);
  const [cursor, setCursor] = useState(0);
  const [doneCount, setDoneCount] = useState(0);

  const groups: Group[] = useMemo(() => {
    const by = new Map<string, Group>();
    for (const r of page?.page ?? []) {
      const p = r.participants[0];
      const key = p?.address ?? r.id;
      if (!by.has(key)) by.set(key, { sender: key, name: who(p), rows: [] });
      by.get(key)!.rows.push(r);
    }
    return [...by.values()];
  }, [page]);
  const cur = groups[Math.min(cursor, Math.max(0, groups.length - 1))];

  const decide = async (g: Group | undefined, approve: boolean, kind?: Kind) => {
    if (!g) return;
    const r = await attempt(() => screen({ sessionToken: token, threadId: g.rows[0].id, approve, kind }));
    if (!r) return;
    setDoneCount((n) => n + 1);
    const where = kind === "newsletter" ? " into the Feed" : kind === "record" ? " into Records" : "";
    say(approve ? `Approved ${g.name}${where}. Their mail goes straight through now` : `Blocked ${g.name}. You won't see them again`);
  };

  useKeys({
    j: () => setCursor((c) => Math.min(groups.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    y: () => void decide(cur, true),
    n: () => void decide(cur, false),
    f: () => void decide(cur, true, "newsletter"),
    r: () => void decide(cur, true, "record"),
    Enter: () => cur && onOpen(cur.sender),
  });

  return (
    <div className="pane">
      <div className="ph">
        <span className="pt">Screener</span>
        <span className="mono d3">{groups.length} waiting</span>
      </div>
      <div className="scroll">
        <p className="mx-7 mt-5 mb-4 max-w-[560px] text-[13px] leading-[20px] text-ink-soft">
          First-time senders wait here. Approve once and they go straight through. Block and they never reach you. People you write to first skip this.
        </p>
        <div className="mx-7 flex flex-col gap-2.5 pb-8">
          {groups.map((g, i) => {
            const r = g.rows[0];
            return (
              <div key={g.sender} className={`card flex items-start gap-3.5 px-4 py-3.5 ${i === cursor ? "kx" : ""}`} style={i === cursor ? { borderColor: "var(--edge)" } : undefined} onClick={() => setCursor(i)}>
                <span className="av mt-0.5" style={{ border: "1px dashed var(--ink-faint)", background: "none" }}>
                  {initials(r.participants[0])}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-baseline gap-2">
                    <b className="font-semibold">{g.name}</b>
                    <span className="mono d3 truncate">{g.sender}</span>
                    <span className="mono d3 ml-auto">{g.rows.length > 1 ? plural(g.rows.length, "email") : shortTime(r.lastMessageAt)}</span>
                  </div>
                  <button className="truncate border-0 bg-transparent p-0 text-left" onClick={() => onOpen(g.sender)} title="Read what they sent">
                    <b className="font-medium">{r.subject}</b> <span className="text-ink-soft">— {r.snippet}</span>
                  </button>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button className="s" variant="primary" keys={["Y"]} onClick={() => void decide(g, true)}>
                      Approve
                    </Button>
                    <Button className="s" keys={["N"]} onClick={() => void decide(g, false)}>
                      Block
                    </Button>
                    <Button className="s ghost" keys={["F"]} onClick={() => void decide(g, true, "newsletter")}>
                      Feed
                    </Button>
                    <Button className="s ghost" keys={["R"]} onClick={() => void decide(g, true, "record")}>
                      Records
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
          {!groups.length && (
            <div className="empty d3">
              {doneCount ? `All screened. ${plural(doneCount, "sender")} decided.` : "Nobody waiting. New senders show up here when the Screener is on."}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
