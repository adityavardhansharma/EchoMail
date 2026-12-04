import { describe, expect, it } from "vitest";
import type { Id } from "./_generated/dataModel";
import { collapse, familyOf, fileKind, isClutter } from "./lib/fileLibrary";

let n = 0;
const row = (filename: string, size: number, date: number) => ({
  id: `a${++n}` as Id<"attachments">,
  filename,
  contentType: "application/octet-stream",
  size,
  kind: fileKind(filename, ""),
  date,
  threadId: `t${n}` as Id<"threads">,
  messageId: `m${n}` as Id<"messages">,
  subject: "s",
  from: { address: "x@y.com" },
  direction: "in" as const,
});

describe("files library", () => {
  it("sorts files into kinds by extension, then by type", () => {
    expect(fileKind("plan.PDF", "")).toBe("document");
    expect(fileKind("budget.xlsx", "")).toBe("sheet");
    expect(fileKind("review.key", "")).toBe("slides");
    expect(fileKind("shot", "image/jpeg")).toBe("image");
    expect(fileKind("bundle.tgz", "")).toBe("archive");
    expect(fileKind("thing.bin", "application/octet-stream")).toBe("other");
  });

  it("leaves out signature logos and spacer images, never real files", () => {
    expect(isClutter("image001.png", "image/png", 40_000)).toBe(true);
    expect(isClutter("logo.png", "image/png", 8_000)).toBe(true);
    expect(isClutter("photo.jpg", "image/jpeg", 1_200)).toBe(true);
    expect(isClutter("shoot-select-01.jpg", "image/jpeg", 2_400_000)).toBe(false);
    expect(isClutter("tiny.pdf", "application/pdf", 900)).toBe(false);
  });

  it("knows versions of one file by name", () => {
    expect(familyOf("Services-Agreement-v3.docx")).toBe(familyOf("Services Agreement (final).docx"));
    expect(familyOf("deck_v2.pdf")).toBe(familyOf("deck.pdf"));
    expect(familyOf("deck.pdf")).not.toBe(familyOf("deck.key"));
  });

  it("shows the same file once and marks older versions", () => {
    const out = collapse([row("contract-v2.docx", 100, 1), row("contract-v3.docx", 120, 3), row("notes.pdf", 50, 2), row("notes.pdf", 50, 4)]);
    expect(out.map((r) => r.filename)).toEqual(["notes.pdf", "contract-v3.docx", "contract-v2.docx"]);
    expect(out[0].copies).toBe(2);
    expect(out[1]).toMatchObject({ versions: 2, superseded: false });
    expect(out[2]).toMatchObject({ versions: 2, superseded: true });
  });
});
