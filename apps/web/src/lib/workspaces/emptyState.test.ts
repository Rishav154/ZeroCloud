import { describe, expect, it } from "vitest";
import { GOOGLE_WORKSPACE_VAULT_NOTICE, shouldShowGoogleVaultNotice } from "./emptyState";

describe("Google workspace empty state", () => {
  const noVaultGoogle = { id: "70ae87d5-1a98-4af2-9f2c-48d93679fc36", email: "google@example.test", displayName: "Google", authProvider: "google" as const, fingerprint: null, keyAlg: null };

  it("shows the setup notice only for an empty Google account without a vault", () => {
    expect(shouldShowGoogleVaultNotice(noVaultGoogle, 0)).toBe(true);
    expect(GOOGLE_WORKSPACE_VAULT_NOTICE).toContain("set a ZeroCloud password");
    expect(shouldShowGoogleVaultNotice({ ...noVaultGoogle, fingerprint: "a".repeat(64), keyAlg: "P-256" }, 0)).toBe(false);
    expect(shouldShowGoogleVaultNotice(noVaultGoogle, 1)).toBe(false);
  });
});
