import { describe, expect, it, vi } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  buildIdentityBackupAad,
  createRecoverableIdentity,
  deriveAccountKeys,
  deriveIdentityBackupKey,
  isValidAuthSecret,
  normalizeAccountEmail,
  restoreIdentityBackup,
  open,
  sealIdentityBackup,
  fingerprintPublicKey,
} from "./index.js";

describe("password-derived identity recovery", () => {
  it.each([false, true])("derives independent Google vault backup keys and restores the same identity (P-256=%s)", async (forceP256) => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveIdentityBackupKey("Strong ZeroCloud password 2026", salt, 100_000);
    const same = await deriveIdentityBackupKey("Strong ZeroCloud password 2026", salt, 100_000);
    const wrong = await deriveIdentityBackupKey("Different ZeroCloud password 2026", salt, 100_000);
    expect(key.extractable).toBe(false);
    const original = await createRecoverableIdentity(key, forceP256);
    expect((await restoreIdentityBackup(original.backup, same, original.publicKeyRaw)).fingerprint).toBe(original.fingerprint);
    await expect(restoreIdentityBackup(original.backup, wrong, original.publicKeyRaw)).rejects.toThrow();
  });

  it("normalizes the password and email and derives independent keys deterministically", async () => {
    const first = await deriveAccountKeys("Café long pass phrase 2026", " USER@Example.com ", 100_000);
    const normalized = await deriveAccountKeys("Cafe\u0301 long pass phrase 2026", "user@example.com", 100_000);
    expect(first.authSecret).toBe(normalized.authSecret);
    expect(first.authSecret).toHaveLength(43);
    expect(normalizeAccountEmail(" User@Example.COM ")).toBe("user@example.com");
    expect(first.backupKey.extractable).toBe(false);
    expect(first.authSecret).not.toBe("Café long pass phrase 2026".padEnd(43, "x"));
    const vector = await deriveAccountKeys("correct horse battery staple", "vector@example.test", 100_000);
    expect(vector.authSecret).toBe("4eEPufGo7odjfDuLlXG-Vitg_YBdCsXiB1raoveAf74");
  });

  it("accepts exactly the auth secret format and rejects raw or malformed values", () => {
    expect(isValidAuthSecret("A".repeat(43))).toBe(true);
    expect(isValidAuthSecret("raw-password")).toBe(false);
    expect(isValidAuthSecret("A".repeat(42))).toBe(false);
    expect(isValidAuthSecret("A".repeat(42) + "+")).toBe(false);
  });

  it.each([false, true])("backs up and restores a non-extractable identity (P-256=%s)", async (forceP256) => {
    const keys = await deriveAccountKeys("strong-password-for-test", "test@example.com", 100_000);
    const original = await createRecoverableIdentity(keys.backupKey, forceP256);
    expect(original.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", original.privateKey)).rejects.toThrow();
    const restored = await restoreIdentityBackup(original.backup, keys.backupKey, original.publicKeyRaw);
    expect(restored.fingerprint).toBe(original.fingerprint);
    expect(await fingerprintPublicKey(restored.publicKeyRaw)).toBe(original.fingerprint);
    expect(restored.privateKey.extractable).toBe(false);
  });

  it("rejects a wrong password and AAD changes", async () => {
    const keys = await deriveAccountKeys("strong-password-for-test", "test@example.com", 100_000);
    const wrong = await deriveAccountKeys("another-password-for-test", "test@example.com", 100_000);
    const original = await createRecoverableIdentity(keys.backupKey, true);
    await expect(restoreIdentityBackup(original.backup, wrong.backupKey, original.publicKeyRaw)).rejects.toThrow();
    for (const tampered of [
      { ...original.backup, alg: "X25519" as const },
      { ...original.backup, fingerprint: "0".repeat(64) },
      { ...original.backup, version: 2 as 1 },
    ]) {
      await expect(restoreIdentityBackup(tampered, keys.backupKey, original.publicKeyRaw)).rejects.toThrow();
    }
    expect(buildIdentityBackupAad("P-256", original.fingerprint, 1)).not.toEqual(buildIdentityBackupAad("P-256", original.fingerprint, 2));
  });

  it("re-encrypts the same identity under a new password backup key", async () => {
    const oldKeys = await deriveAccountKeys("old-strong-password", "change@example.com", 100_000);
    const newKeys = await deriveAccountKeys("new-strong-password", "change@example.com", 100_000);
    const original = await createRecoverableIdentity(oldKeys.backupKey, true);
    const pkcs8 = await open(oldKeys.backupKey, base64ToBytes(original.backup.blob), buildIdentityBackupAad(original.algorithm, original.fingerprint, original.backup.version));
    let ciphertext: Uint8Array;
    try {
      ciphertext = await sealIdentityBackup(newKeys.backupKey, pkcs8, original.algorithm, original.fingerprint);
    } finally {
      pkcs8.fill(0);
    }
    const changedBackup = { ...original.backup, blob: bytesToBase64(ciphertext) };
    await expect(restoreIdentityBackup(changedBackup, oldKeys.backupKey, original.publicKeyRaw)).rejects.toThrow();
    expect((await restoreIdentityBackup(changedBackup, newKeys.backupKey, original.publicKeyRaw)).fingerprint).toBe(original.fingerprint);
  });

  it("rejects a decrypted private key that does not match the registered public key", async () => {
    const keys = await deriveAccountKeys("strong-password-for-test", "test@example.com", 100_000);
    const registered = await createRecoverableIdentity(keys.backupKey, true);
    const other = await createRecoverableIdentity(keys.backupKey, true);
    const otherPkcs8 = await open(keys.backupKey, base64ToBytes(other.backup.blob), buildIdentityBackupAad(other.algorithm, other.fingerprint, other.backup.version));
    let blob: Uint8Array;
    try {
      blob = await sealIdentityBackup(keys.backupKey, otherPkcs8, registered.algorithm, registered.fingerprint);
    } finally {
      otherPkcs8.fill(0);
    }
    await expect(restoreIdentityBackup({ ...registered.backup, blob: bytesToBase64(blob) }, keys.backupKey, registered.publicKeyRaw)).rejects.toThrow();
  });

  it("zeroes the temporary plaintext buffer passed to WebCrypto", async () => {
    const keys = await deriveAccountKeys("strong-password-for-test", "test@example.com", 100_000);
    const plaintext = new Uint8Array([1, 2, 3, 4]);
    let captured: Uint8Array | null = null;
    const originalEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (algorithm, key, data) => {
      if (data instanceof ArrayBuffer) captured = new Uint8Array(data);
      return originalEncrypt(algorithm, key, data);
    });
    try {
      await sealIdentityBackup(keys.backupKey, plaintext, "P-256", "a".repeat(64));
      expect(captured).not.toBeNull();
      expect(Array.from(captured as unknown as Uint8Array).every((byte: number) => byte === 0)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
