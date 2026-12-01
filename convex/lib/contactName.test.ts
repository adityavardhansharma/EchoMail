import { describe, expect, it } from "vitest";
import { cleanName, pickName } from "./contactName";

describe("contact names", () => {
  it("drops names that are just the address", () => {
    expect(cleanName("adityaradhika13@gmail.com", "adityaradhika13@gmail.com")).toBeUndefined();
    expect(cleanName("adityaradhika13", "adityaradhika13@gmail.com")).toBeUndefined();
    expect(cleanName(' "Maya  Chen" ', "maya@x.io")).toBe("Maya Chen");
    expect(cleanName("", "maya@x.io")).toBeUndefined();
  });

  it("fills an empty name from any source", () => {
    expect(pickName({}, { name: "Maya", source: "others" })).toEqual({ name: "Maya", source: "others" });
  });

  it("prefers the name people send with over what others typed", () => {
    expect(pickName({ name: "maya from work", source: "others" }, { name: "Maya Chen", source: "self" })).toEqual({ name: "Maya Chen", source: "self" });
    expect(pickName({ name: "Maya Chen", source: "self" }, { name: "maya from work", source: "others" })).toBeNull();
  });

  it("follows a changed display name from the same source", () => {
    expect(pickName({ name: "Maya Chen", source: "self" }, { name: "Maya Chen-Ortiz", source: "self" })).toEqual({ name: "Maya Chen-Ortiz", source: "self" });
  });

  it("never overrides a name you set, and treats old names as the weakest", () => {
    expect(pickName({ name: "Mum", source: "you" }, { name: "Priya Raman", source: "self" })).toBeNull();
    expect(pickName({ name: "old" }, { name: "Maya Chen", source: "self" })).toEqual({ name: "Maya Chen", source: "self" });
    expect(pickName({ name: "Maya", source: "self" }, { name: "Mum", source: "you" })).toEqual({ name: "Mum", source: "you" });
  });
});
