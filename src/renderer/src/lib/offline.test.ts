import { describe, expect, it } from "vitest";
import { KEEP_DAYS, KEEP_THREADS, trimSnapshot } from "./offline";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 4);

describe("offline snapshot", () => {
  it("keeps only the newest recent threads and drops huge bodies", () => {
    const threads: Record<string, { at: number; value: unknown }> = {};
    for (let i = 0; i < KEEP_THREADS + 20; i++) threads[`t${i}`] = { at: now - i * 60_000, value: { messages: [] } };
    threads.old = { at: now - (KEEP_DAYS + 1) * DAY, value: { messages: [] } };
    threads.big = { at: now, value: { messages: [{ html: "x".repeat(300_000) }, { html: "<p>ok</p>" }] } };
    const out = trimSnapshot({ v: 1, savedAt: now, values: {}, threads, outbox: [] }, now);
    expect(Object.keys(out.threads)).toHaveLength(KEEP_THREADS);
    expect(out.threads.old).toBeUndefined();
    expect(out.threads.t0).toBeDefined();
    const big = out.threads.big.value as { messages: { html: string | null }[] };
    expect(big.messages[0].html).toBeNull();
    expect(big.messages[1].html).toBe("<p>ok</p>");
  });
});
