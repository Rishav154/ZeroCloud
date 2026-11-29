import { describe, expect, it } from "vitest";
import { COMMON_PASSWORD_BLOCKLIST, validatePassword } from "./passwordPolicy";

describe("registration password policy", () => {
  it("bundles 1,000 common passwords and rejects weak or blocked passwords", () => {
    expect(COMMON_PASSWORD_BLOCKLIST).toHaveLength(1000);
    expect(validatePassword("short")).toContain("12 characters");
    expect(validatePassword("password12345")).toContain("less common");
    expect(validatePassword("Ｃａｆｅ\u0301 1234567")).toBeNull();
  });
});
