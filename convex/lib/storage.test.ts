import { describe, expect, it } from "vitest";
import { ownsUploadKey } from "./storage";

describe("storage upload key ownership", () => {
  it("accepts exact up/<userId>/<24-char-token> keys", () => {
    const uid = "k5728x9abc123def456";
    const tok = "AbCdEfGhIjKlMnOpQrStUvWx";
    expect(ownsUploadKey(uid, `up/${uid}/${tok}`)).toBe(true);
  });

  it("rejects path traversal and wrong prefixes or token lengths", () => {
    const uid = "k5728x9abc123def456";
    expect(ownsUploadKey(uid, `up/${uid}/../../att/victim/AbCdEfGhIjKlMnOpQrStUvWx`)).toBe(false);
    expect(ownsUploadKey(uid, `up/${uid}/short`)).toBe(false);
    expect(ownsUploadKey(uid, `att/${uid}/AbCdEfGhIjKlMnOpQrStUvWx`)).toBe(false);
    expect(ownsUploadKey(uid, `up/other/AbCdEfGhIjKlMnOpQrStUvWx`)).toBe(false);
  });
});
