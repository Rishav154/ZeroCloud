import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createGoogleFlow,
  googleCodeChallenge,
  isSafeReturnTo,
  signGoogleFlowCookie,
  verifyGoogleFlowCookie,
} from "./googleOAuth.js";

describe("Google OAuth flow helpers", () => {
  it("accepts only safe relative return paths", () => {
    expect(isSafeReturnTo("/workspaces?tab=recent")).toBe(true);
    expect(isSafeReturnTo("/")).toBe(true);
    for (const path of ["//evil.example", "https://evil.example", "/\\evil.example", "/foo\\bar"]) {
      expect(isSafeReturnTo(path)).toBe(false);
    }
    expect(createGoogleFlow("//evil.example", null).returnTo).toBe("/workspaces");
  });

  it("signs a ten-minute flow cookie and rejects tampering and expiry", () => {
    const now = 1_800_000_000_000;
    const flow = createGoogleFlow("/workspaces", "zcg_AAAAAAAAAAAAAAAAAAAAAA", now);
    const cookie = signGoogleFlowCookie(flow, "test-signing-secret");
    expect(verifyGoogleFlowCookie(cookie, "test-signing-secret", now)).toEqual(flow);
    expect(verifyGoogleFlowCookie(`${cookie}x`, "test-signing-secret", now)).toBeNull();
    expect(verifyGoogleFlowCookie(cookie, "test-signing-secret", now + 601_000)).toBeNull();
  });

  it("uses the PKCE S256 SHA-256 code challenge", () => {
    const verifier = "a".repeat(43);
    expect(googleCodeChallenge(verifier)).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});
