import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dir = { path: "" };

vi.mock("electron", () => ({
  app: { getPath: () => dir.path },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, ""),
  },
}));

vi.stubGlobal("__ECHOMAIL_CONVEX_URL__", "https://silent-echidna-641.convex.cloud");

const { clearSession, deploymentTag, getSession, setSession } = await import("./sessionStore");

describe("sessionStore", () => {
  beforeEach(() => {
    dir.path = mkdtempSync(join(tmpdir(), "echomail-session-"));
  });

  it("tags deployments by host, safely", () => {
    expect(deploymentTag("https://silent-echidna-641.convex.cloud")).toBe("silent-echidna-641.convex.cloud");
    expect(deploymentTag("http://127.0.0.1:3210")).toBe("127.0.0.1_3210");
    expect(deploymentTag("")).toBe("default");
  });

  it("stores the token per deployment", () => {
    setSession("tok");
    expect(existsSync(join(dir.path, "session-silent-echidna-641.convex.cloud.bin"))).toBe(true);
    expect(getSession()).toBe("tok");
    clearSession();
    expect(getSession()).toBeNull();
  });

  it("reads a legacy token, keeps it when cleared, and drops it after a new sign-in", () => {
    const legacy = join(dir.path, "session.bin");
    writeFileSync(legacy, "enc:old");
    expect(getSession()).toBe("old");
    clearSession();
    expect(existsSync(legacy)).toBe(true);
    setSession("new");
    expect(existsSync(legacy)).toBe(false);
    expect(getSession()).toBe("new");
  });
});
