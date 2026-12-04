import { describe, expect, it } from "vitest";
import { bounceReason, nextStatus } from "./delivery";
import { isReactionPart, isSingleEmoji, parseReaction } from "./reactions";

describe("delivery status", () => {
  it("never lets a late delivery report hide a bounce", () => {
    expect(nextStatus(undefined, "delivered")).toBe("delivered");
    expect(nextStatus("delivered", "bounced")).toBe("bounced");
    expect(nextStatus("bounced", "delivered")).toBeNull();
    expect(nextStatus("delivered", "delivered")).toBeNull();
    expect(nextStatus("delivered", "complained")).toBe("complained");
  });

  it("explains bounces in plain words and says when retrying helps", () => {
    expect(bounceReason({ type: "Permanent", subType: "Suppressed" }).reason).toMatch(/bounced before/);
    expect(bounceReason({ type: "Permanent", subType: "General", message: "550 5.1.1 user unknown" })).toEqual({ reason: "The address doesn't exist. Check it for a typo.", temporary: false });
    expect(bounceReason({ type: "Transient", subType: "MailboxFull" }).temporary).toBe(true);
    expect(bounceReason({ type: "Transient", subType: "General" }).reason).toMatch(/later usually works/);
    expect(bounceReason({ type: "Permanent", subType: "ContentRejected" }).reason).toMatch(/spam/);
    expect(bounceReason(undefined).reason).toBe("Their server refused it.");
  });
});

describe("reactions", () => {
  it("accepts exactly Gmail's format", () => {
    expect(parseReaction('{"version":1,"emoji":"👍"}')).toBe("👍");
    expect(parseReaction('{"version":1,"emoji":"👍🏽"}')).toBe("👍🏽");
    expect(parseReaction('{"version":1,"emoji":"👨‍👩‍👧"}')).toBe("👨‍👩‍👧");
    expect(parseReaction('{"version":"1","emoji":"👍"}')).toBeNull();
    expect(parseReaction('{"version":2,"emoji":"👍"}')).toBeNull();
    expect(parseReaction('{"version":1,"emoji":"👍👍"}')).toBeNull();
    expect(parseReaction('{"version":1,"emoji":"ok"}')).toBeNull();
    expect(parseReaction("not json")).toBeNull();
    expect(isSingleEmoji("")).toBe(false);
  });

  it("only counts the part when it isn't an attachment", () => {
    expect(isReactionPart("text/vnd.google.email-reaction+json; charset=utf-8", "inline")).toBe(true);
    expect(isReactionPart("text/vnd.google.email-reaction+json", undefined)).toBe(true);
    expect(isReactionPart("text/vnd.google.email-reaction+json", "attachment")).toBe(false);
    expect(isReactionPart("application/json", "inline")).toBe(false);
  });
});
