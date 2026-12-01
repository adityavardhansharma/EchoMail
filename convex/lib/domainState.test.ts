import { describe, expect, it } from "vitest";
import { addressesUnlocked, canReceive, canSend, localPartProblem, normalizeDomainName, toDomainArg } from "./domainState";

const rec = (record: string, type: string, status: string) => ({ record, type, status, name: "", value: "" });

describe("domain state", () => {
  it("receives once the receiving MX verifies, sends once DKIM verifies", () => {
    const d = { status: "partially_verified", sending: true, receiving: true, records: [rec("DKIM", "TXT", "verified"), rec("Receiving MX", "MX", "pending"), rec("SPF", "MX", "verified")] };
    expect(canSend(d)).toBe(true);
    expect(canReceive(d)).toBe(false);
    expect(addressesUnlocked(d)).toBe(true);
    expect(addressesUnlocked({ ...d, records: [rec("DKIM", "TXT", "pending")] })).toBe(false);
  });
  it("normalizes domain names and checks local parts", () => {
    expect(normalizeDomainName(" https://Mail.Example.com/ ")).toBe("mail.example.com");
    expect(normalizeDomainName("localhost")).toBeNull();
    expect(normalizeDomainName("-bad.com")).toBeNull();
    expect(localPartProblem("support")).toBeNull();
    expect(localPartProblem("a..b")).not.toBeNull();
    expect(localPartProblem(".x")).not.toBeNull();
  });
  it("maps Resend's domain shape", () => {
    const d = toDomainArg({ id: "d1", name: "h.dev", status: "pending", region: "eu-west-1", capabilities: { sending: "enabled", receiving: "enabled" }, records: [{ record: "Receiving MX", name: "h.dev", type: "MX", value: "inbound-smtp.eu-west-1.amazonaws.com", ttl: "Auto", priority: 10, status: "pending" }] });
    expect(d).toMatchObject({ receiving: true, sending: true, records: [{ priority: 10, ttl: "Auto" }] });
  });
});
