import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => "/tmp" },
  dialog: {},
  nativeImage: {},
  session: { fromPartition: vi.fn() },
}));

import { isStorageUrl, safeFilename } from "./files";

describe("files", () => {
  it("rejects unpinned https storage hosts", () => {
    expect(isStorageUrl("https://evil.convex.cloud/storage/1")).toBe(false);
    expect(isStorageUrl("https://other.r2.cloudflarestorage.com/b/k")).toBe(false);
    expect(isStorageUrl("http://127.0.0.1:3210/api/storage/1")).toBe(true);
  });

  it("sanitizes filenames", () => {
    expect(safeFilename("../../etc/passwd")).toBe("passwd");
    expect(safeFilename("..")).toBe("attachment");
  });
});
