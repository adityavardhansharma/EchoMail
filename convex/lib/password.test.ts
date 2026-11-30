import { describe, expect, it } from "vitest";
import { hashSecret, passwordProblem, verifySecret } from "./password";

describe("password hashing", () => {
  it("verifies the right password and rejects others", async () => {
    const h = await hashSecret("correct horse battery");
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifySecret("correct horse battery", h)).toBe(true);
    expect(await verifySecret("correct horse batterY", h)).toBe(false);
    expect(await verifySecret("x", "not-a-hash")).toBe(false);
  });
  it("salts every hash", async () => {
    expect(await hashSecret("same")).not.toBe(await hashSecret("same"));
  });
  it("explains weak passwords", () => {
    expect(passwordProblem("short")).toMatch(/at least 10/);
    expect(passwordProblem("long enough pass")).toBeNull();
  });
});
