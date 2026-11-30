import { afterEach, describe, expect, it, vi } from "vitest";
import { base64ToBytes, bytesToBase64, createRecoverableIdentity, deriveIdentityBackupKey } from "@zerocloud/shared";
import { createGoogleVault, registerAccount, restoreGoogleVault } from "./api";
import type { SessionUser } from "./session";

vi.mock("../identity/identityStore", () => ({
  loadIdentityByFingerprint: vi.fn(),
  resetIdentity: vi.fn(),
  saveIdentity: vi.fn(),
  setActiveIdentity: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

describe("account API client password gate", () => {
  it("rejects a weak or blocklisted registration password before making a request", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(registerAccount({ email: "test@example.com", displayName: "Test", password: "password12345" })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Google vault client", () => {
  const user: SessionUser = {
    id: "70ae87d5-1a98-4af2-9f2c-48d93679fc36",
    email: "google@example.test", displayName: "Google Person", authProvider: "google",
    fingerprint: null, keyAlg: null,
  };

  it("rejects weak setup passwords before making a request", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(createGoogleVault({ accessToken: "session", user, password: "password123" })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends only public identity data and ciphertext during setup, then refetches /me", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/google/vault")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body).not.toHaveProperty("password");
        expect(body).not.toHaveProperty("backupKey");
        const currentUser = { ...user, fingerprint: body.fingerprint as string, keyAlg: body.keyAlg as "X25519" | "P-256" };
        return Response.json({ vault: true, user: currentUser }, { status: 201 });
      }
      expect(path.endsWith("/me")).toBe(true);
      return Response.json({ vault: true, user: { ...user, fingerprint: "a".repeat(64), keyAlg: "P-256" }, kdfSalt: "AAAAAAAAAAAAAAAAAAAAAA", kdfIterations: 600000, publicKey: "AA==" });
    });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await createGoogleVault({ accessToken: "session", user, password: "A strong personal phrase 2026" });
    expect(result.session.vault).toBe(true);
    expect(result.session.user.fingerprint).toBe(result.identity.fingerprint);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/auth/google/vault");
    expect(String(fetchSpy.mock.calls[1]?.[0])).toContain("/me");
  });

  it("restores the registered Google identity using the password only in local derivation", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const backupKey = await deriveIdentityBackupKey("A strong personal phrase 2026", salt, 100000);
    const identity = await createRecoverableIdentity(backupKey, true);
    const vaultUser: SessionUser = { ...user, fingerprint: identity.fingerprint, keyAlg: identity.algorithm };
    const encodedSalt = bytesToBase64(salt).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.method).toBeUndefined();
      expect(init?.body).toBeUndefined();
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/me")) return Response.json({ user: vaultUser, vault: true, kdfSalt: encodedSalt, kdfIterations: 100000, publicKey: bytesToBase64(identity.publicKeyRaw) });
      return Response.json(identity.backup);
    });
    vi.stubGlobal("fetch", fetchSpy);
    await expect(restoreGoogleVault({ accessToken: "session", user: vaultUser, password: "A strong personal phrase 2026" })).resolves.toBeUndefined();
    await expect(restoreGoogleVault({ accessToken: "session", user: vaultUser, password: "A different personal phrase 2026" })).rejects.toMatchObject({ code: "RESTORE_FAILED", message: "Could not restore this identity. Check the password and try again." });
    expect(fetchSpy.mock.calls.every(([, init]) => init?.body === undefined)).toBe(true);
    expect(base64ToBytes(bytesToBase64(salt))).toEqual(salt);
  });
});
