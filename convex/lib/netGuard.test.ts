import { describe, expect, it } from "vitest";
import { blockedHostname, isPrivateAddress } from "./netGuard";

describe("netGuard", () => {
  it("blocks private, loopback, link-local, CGNAT, and multicast addresses", () => {
    expect(isPrivateAddress("127.0.0.1")).toBe(true);
    expect(isPrivateAddress("10.1.2.3")).toBe(true);
    expect(isPrivateAddress("169.254.169.254")).toBe(true);
    expect(isPrivateAddress("172.16.0.1")).toBe(true);
    expect(isPrivateAddress("192.168.1.1")).toBe(true);
    expect(isPrivateAddress("100.64.0.1")).toBe(true);
    expect(isPrivateAddress("::1")).toBe(true);
    expect(isPrivateAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true);
    expect(isPrivateAddress("fd00::1")).toBe(true);
    expect(isPrivateAddress("fe80::1")).toBe(true);
  });

  it("allows public IPv4 and IPv6 addresses", () => {
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("1.1.1.1")).toBe(false);
    expect(isPrivateAddress("2606:4700::1")).toBe(false);
  });

  it("blocks localhost, .local, and .internal hostnames", () => {
    expect(blockedHostname("localhost")).toBe(true);
    expect(blockedHostname("sub.localhost.")).toBe(true);
    expect(blockedHostname("printer.local")).toBe(true);
    expect(blockedHostname("metadata.google.internal")).toBe(true);
    expect(blockedHostname("example.com")).toBe(false);
  });
});
