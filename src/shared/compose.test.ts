import { describe, expect, it } from "vitest";
import { composeDraftFromHash, isDraftId, validComposeEvent } from "./compose";

const id = "js7fx29gr92dfdqagvrfqqhqqd8kfrdw";

describe("pop-out compose messages", () => {
  it("reads the draft from the window hash and nothing else", () => {
    expect(composeDraftFromHash(`#compose=${id}`)).toBe(id);
    expect(composeDraftFromHash("#compose=../../etc")).toBeNull();
    expect(composeDraftFromHash(`#compose=${id}&x=1`)).toBeNull();
    expect(composeDraftFromHash("")).toBeNull();
  });

  it("accepts only well-formed events", () => {
    expect(isDraftId(id)).toBe(true);
    expect(isDraftId("short")).toBe(false);
    expect(validComposeEvent({ type: "queued", draftId: id, sendAt: Date.now(), kind: "undo" })).toBe(true);
    expect(validComposeEvent({ type: "queued", draftId: id, sendAt: "soon", kind: "undo" })).toBe(false);
    expect(validComposeEvent({ type: "sent", threadId: id })).toBe(true);
    expect(validComposeEvent({ type: "open", draftId: "<script>" })).toBe(false);
    expect(validComposeEvent({ type: "delete", draftId: id })).toBe(false);
    expect(validComposeEvent(null)).toBe(false);
  });
});
