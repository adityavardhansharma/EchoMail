import { describe, expect, it } from "vitest";
import { aliasLocalProblem, aliasQuota, checkLeak, labelFromLocal, randomAliasLocal, reverseLocal } from "./aliases";

describe("alias names", () => {
  it("makes readable random names and opaque reverse names", () => {
    for (let i = 0; i < 50; i++) expect(randomAliasLocal()).toMatch(/^[a-z]+\.[a-z]+\.\d{2}$/);
    expect(randomAliasLocal(() => 0)).toBe("quiet.fox.00");
    expect(reverseLocal()).toMatch(/^rv\.[a-z2-9]{12}$/);
    expect(aliasLocalProblem("netflix")).toBeNull();
    expect(aliasLocalProblem("rv.mine")).toMatch(/reserved/);
    expect(aliasLocalProblem("-x")).not.toBeNull();
    expect(labelFromLocal("lumen-coffee")).toBe("Lumen coffee");
  });
});

describe("leak detection", () => {
  it("trusts the first sender's organization, then flags others", () => {
    const a = checkLeak({ trusted: [], leak: null, senderAddress: "info@mail.netflix.com", at: 1 });
    expect(a).toEqual({ trusted: ["netflix.com"], leak: null, unrelated: false });
    expect(checkLeak({ trusted: a.trusted, leak: null, senderAddress: "help@netflix.com", at: 2 }).unrelated).toBe(false);
    const b = checkLeak({ trusted: a.trusted, leak: null, senderAddress: "deals@spammy.biz", at: 3 });
    expect(b.leak).toEqual({ domains: ["spammy.biz"], messages: 1, senders: ["deals@spammy.biz"], since: 3 });
    const c = checkLeak({ trusted: a.trusted, leak: b.leak, senderAddress: "x@other.io", at: 4 });
    expect(c.leak).toMatchObject({ domains: ["spammy.biz", "other.io"], messages: 2, since: 3 });
  });
  it("counts quota the way Resend bills it", () => {
    expect(aliasQuota({ received: 10, forwarded: 3, replied: 1, sent: 2 })).toBe(20);
  });
});
