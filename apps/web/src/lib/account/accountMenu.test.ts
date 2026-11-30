import { describe, expect, it } from "vitest";
import { accountInitial, shortFingerprint } from "./accountMenu";

describe("account menu helpers", () => {
  it("uses a trimmed uppercase initial and a safe fallback", () => {
    expect(accountInitial("Rishav")).toBe("R");
    expect(accountInitial("  m")).toBe("M");
    expect(accountInitial("A")).toBe("A");
    expect(accountInitial("   ")).toBe("?");
    expect(accountInitial("")).toBe("?");
    expect(accountInitial("🦊 Rishav")).toBe("?");
    expect(accountInitial(undefined)).toBe("?");
  });

  it("formats the first twelve fingerprint hex characters in lowercase", () => {
    expect(shortFingerprint("A3F97C210BE4" + "f".repeat(52))).toBe("a3f9 · 7c21 · 0be4");
  });

  it("handles short and malformed fingerprints without throwing", () => {
    expect(shortFingerprint("abc123")).toBe("Unavailable");
    expect(shortFingerprint("a3f9-7c21-0be4")).toBe("Unavailable");
    expect(shortFingerprint(null)).toBe("Unavailable");
  });
});
