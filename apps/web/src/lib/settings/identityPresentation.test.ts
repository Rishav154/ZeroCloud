import { describe, expect, it } from "vitest";
import { groupFingerprint, matchesTypedDisplayName } from "./identityPresentation";

describe("identity settings presentation", () => {
  it("groups a fingerprint into blocks of four", () => {
    expect(groupFingerprint("0123456789abcdef")).toBe("0123 4567 89ab cdef");
    expect(groupFingerprint("abc")).toBe("abc");
  });

  it("requires an exact, case-sensitive display name after trimming", () => {
    expect(matchesTypedDisplayName("  Rishav  ", "Rishav")).toBe(true);
    expect(matchesTypedDisplayName("rishav", "Rishav")).toBe(false);
    expect(matchesTypedDisplayName("", "Rishav")).toBe(false);
    expect(matchesTypedDisplayName("Rishav", "Rishav ")).toBe(false);
  });
});
