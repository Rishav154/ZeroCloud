import {
  base64ToBytes,
  bytesToBase64,
  open,
  createRecoverableIdentity,
  deriveAccountKeys,
  deriveIdentityBackupKey,
  deriveIdentityBackupAuthSecret,
  fingerprintPublicKey,
  isValidAuthSecret,
  normalizeAccountEmail,
  restoreIdentityBackup,
  sealIdentityBackup,
  buildIdentityBackupAad,
  DEFAULT_KDF_ITERATIONS,
  IDENTITY_BACKUP_VERSION,
  type AccountKeys,
  type RecoverableIdentity,
  type IdentityAlgorithm,
  updateDisplayNameSchema,
} from "@zerocloud/shared";
import { z } from "zod";
import { sessionUserSchema, useAuthStore, type AuthSession, type SessionUser } from "./session";
import { loadIdentityByFingerprint, resetIdentity, saveIdentity, setActiveIdentity } from "../identity/identityStore";
import { validatePassword } from "./passwordPolicy";

const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
const preloginSchema = z.object({ kdfIterations: z.number().int(), kdfVersion: z.number().int() });
const registeredSchema = z.object({ accessToken: z.string().min(1), user: sessionUserSchema, vault: z.boolean().default(true) });
const loginSchema = registeredSchema.extend({
  vault: z.literal(true),
  hasBackup: z.boolean(),
  kdfIterations: z.number().int(),
  publicKey: z.string().min(1),
  keyAlg: z.enum(["X25519", "P-256"]),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
const backupSchema = z.object({
  alg: z.enum(["X25519", "P-256"]), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  blob: z.string().min(40).max(2800), version: z.literal(1),
});

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly details?: unknown) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Could not reach the ZeroCloud server", "NETWORK_ERROR", 0);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const hasBearer = Boolean(new Headers(init.headers).get("authorization"));
    if (response.status === 401 && hasBearer) {
      useAuthStore.getState().clearSession();
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
        window.location.assign(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      }
    }
    const error = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(payload);
    throw new ApiError(error.success ? error.data.error.message : "Request failed", error.success ? error.data.error.code : "REQUEST_FAILED", response.status, payload);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new ApiError("The server returned an invalid response", "INVALID_RESPONSE", response.status);
  return parsed.data;
}

async function prelogin(email: string): Promise<{ kdfIterations: number }> {
  const result = await request("/auth/prelogin", preloginSchema, {
    method: "POST", body: JSON.stringify({ email: normalizeAccountEmail(email) }),
  });
  if (result.kdfVersion !== 1) throw new ApiError("This account uses an unsupported password format", "UNSUPPORTED_KDF", 400);
  return { kdfIterations: result.kdfIterations };
}

export async function registerAccount(input: { email: string; password: string; displayName: string }): Promise<AuthSession> {
  const policyError = validatePassword(input.password);
  if (policyError) throw new ApiError(policyError, "WEAK_PASSWORD", 400);
  const kdfStarted = performance.now();
  let keys: AccountKeys;
  try { keys = await deriveAccountKeys(input.password, input.email, DEFAULT_KDF_ITERATIONS); }
  catch { throw new ApiError("Could not secure the account in this browser. Update the browser and try again.", "KDF_FAILED", 0); }
  console.info(`ZeroCloud PBKDF2 and HKDF derivation: ${Math.round(performance.now() - kdfStarted)} ms`);
  if (!isValidAuthSecret(keys.authSecret)) throw new Error("Could not derive account credentials");
  let identity: RecoverableIdentity;
  try { identity = await createRecoverableIdentity(keys.backupKey, process.env.NEXT_PUBLIC_FORCE_P256 === "true"); }
  catch { throw new ApiError("Could not create the encrypted identity backup. No account data was sent.", "IDENTITY_CREATE_FAILED", 0); }
  const response = await request("/auth/register", registeredSchema, {
    method: "POST",
    body: JSON.stringify({
      email: normalizeAccountEmail(input.email), displayName: input.displayName,
      authSecret: keys.authSecret, kdfIterations: DEFAULT_KDF_ITERATIONS,
      publicKey: bytesToBase64(identity.publicKeyRaw), keyAlg: identity.algorithm,
      fingerprint: identity.fingerprint, backup: identity.backup,
    }),
  });
  if (response.user.fingerprint !== identity.fingerprint || response.user.keyAlg !== identity.algorithm) {
    throw new ApiError("The server returned identity information that did not match registration", "IDENTITY_MISMATCH", 400);
  }
  try {
    await saveIdentity(identity);
    await setActiveIdentity(identity.fingerprint);
  } catch (error) {
    await resetIdentity(identity.fingerprint).catch(() => undefined);
    throw new ApiError("The account was created, but this browser could not save its identity. Sign in again to restore it.", "IDENTITY_STORE_FAILED", 0, error);
  }
  return { accessToken: response.accessToken, user: response.user, vault: response.vault };
}

export async function loginAccount(input: { email: string; password: string }, onProgress: (message: string) => void = () => undefined): Promise<AuthSession> {
  const knownPasswordError = validatePassword(input.password);
  if (knownPasswordError) throw new ApiError("Invalid email or password", "INVALID_CREDENTIALS", 401);
  const parameters = await prelogin(input.email);
  onProgress("Securing your credentials…");
  const kdfStarted = performance.now();
  let keys: AccountKeys;
  try { keys = await deriveAccountKeys(input.password, input.email, parameters.kdfIterations); }
  catch { throw new ApiError("Could not derive account credentials in this browser. Update the browser and try again.", "KDF_FAILED", 0); }
  console.info(`ZeroCloud PBKDF2 and HKDF derivation: ${Math.round(performance.now() - kdfStarted)} ms`);
  if (!isValidAuthSecret(keys.authSecret)) throw new Error("Could not derive account credentials");
  const response = await request("/auth/login", loginSchema, {
    method: "POST", body: JSON.stringify({ email: normalizeAccountEmail(input.email), authSecret: keys.authSecret }),
  });
  if (response.fingerprint !== response.user.fingerprint || response.keyAlg !== response.user.keyAlg || !response.vault) {
    throw new ApiError("The server returned invalid account identity data", "INVALID_RESPONSE", 500);
  }
  const registeredPublicKey = base64ToBytes(response.publicKey);
  if (await fingerprintPublicKey(registeredPublicKey) !== response.fingerprint) {
    throw new ApiError("The registered identity information is invalid", "INVALID_RESPONSE", 500);
  }
  let identity = await loadIdentityByFingerprint(response.fingerprint);
  let restored = false;
  if (!identity) {
    if (!response.hasBackup) throw new ApiError("This legacy account has no recoverable identity. It cannot sign in with the new password scheme; create a new account.", "LEGACY_ACCOUNT", 409);
    const backup = await request("/identity-backup", backupSchema, {
      headers: { authorization: `Bearer ${response.accessToken}` },
    });
    if (backup.alg !== response.keyAlg || backup.fingerprint !== response.fingerprint) {
      throw new ApiError("The identity backup does not match this account", "INVALID_BACKUP", 400);
    }
    try {
      onProgress("Restoring your identity…");
      identity = await restoreIdentityBackup(backup, keys.backupKey, registeredPublicKey);
    } catch {
      throw new ApiError("Could not restore this identity. Check the password and try again.", "RESTORE_FAILED", 400);
    }
    try { await saveIdentity(identity); }
    catch { throw new ApiError("Could not save the restored identity in this browser. Check browser storage and retry.", "IDENTITY_STORE_FAILED", 0); }
    restored = true;
  }
  try {
    await setActiveIdentity(response.fingerprint);
  } catch (error) {
    if (restored) await resetIdentity(response.fingerprint).catch(() => undefined);
    throw new ApiError("Could not activate the restored identity. Try signing in again.", "IDENTITY_STORE_FAILED", 0, error);
  }
  try { await navigator.storage?.persist(); } catch { /* Browser storage persistence is optional. */ }
  return { accessToken: response.accessToken, user: response.user, vault: response.vault };
}

export async function changeAccountPassword(input: {
  accessToken: string; user: SessionUser; currentPassword: string; newPassword: string;
}): Promise<string> {
  if (!input.user.fingerprint || !input.user.keyAlg) throw new ApiError("Set up your ZeroCloud encryption vault before changing account credentials", "VAULT_REQUIRED", 409);
  const policyError = validatePassword(input.newPassword);
  if (policyError) throw new ApiError(policyError, "WEAK_PASSWORD", 400);
  const parameters = await prelogin(input.user.email);
  let oldKeys: AccountKeys;
  let newKeys: AccountKeys;
  try {
    oldKeys = await deriveAccountKeys(input.currentPassword, input.user.email, parameters.kdfIterations);
    newKeys = await deriveAccountKeys(input.newPassword, input.user.email, DEFAULT_KDF_ITERATIONS);
  } catch { throw new ApiError("Could not derive account credentials in this browser. Update the browser and try again.", "KDF_FAILED", 0); }
  const backup = await request("/identity-backup", backupSchema, { headers: { authorization: `Bearer ${input.accessToken}` } });
  const identity = await loadIdentityByFingerprint(input.user.fingerprint);
  if (!identity) throw new ApiError("The active browser identity is unavailable", "IDENTITY_NOT_FOUND", 409);
  let pkcs8: Uint8Array;
  try { pkcs8 = await open(oldKeys.backupKey, base64ToBytes(backup.blob), buildIdentityBackupAad(backup.alg, backup.fingerprint, backup.version)); }
  catch { throw new ApiError("The current password could not unlock the identity backup.", "BACKUP_UNLOCK_FAILED", 400); }
  try {
    let blob: Uint8Array;
    try { blob = await sealIdentityBackup(newKeys.backupKey, pkcs8, identity.algorithm, identity.fingerprint, IDENTITY_BACKUP_VERSION); }
    catch { throw new ApiError("Could not re-encrypt the identity backup. Your password was not changed.", "BACKUP_ENCRYPT_FAILED", 0); }
    const changed = await request("/auth/change-password", z.object({ accessToken: z.string(), kdfIterations: z.number() }), {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}` },
      body: JSON.stringify({
        oldAuthSecret: oldKeys.authSecret, newAuthSecret: newKeys.authSecret,
        newKdfIterations: DEFAULT_KDF_ITERATIONS,
        newBackup: { alg: identity.algorithm, fingerprint: identity.fingerprint, blob: bytesToBase64(blob), version: IDENTITY_BACKUP_VERSION },
      }),
    });
    return changed.accessToken;
  } finally {
    pkcs8.fill(0);
  }
}

export async function getCurrentUser(accessToken: string): Promise<{ user: SessionUser; vault: boolean; kdfSalt?: string; kdfIterations?: number; publicKey?: string }> {
  const response = await request("/me", z.object({ user: sessionUserSchema.extend({ createdAt: z.string().datetime() }), vault: z.boolean(), kdfSalt: z.string().optional(), kdfIterations: z.number().int().optional(), publicKey: z.string().optional() }), { headers: { authorization: `Bearer ${accessToken}` } });
  return {
    user: response.user,
    vault: response.vault,
    ...(response.kdfSalt ? { kdfSalt: response.kdfSalt } : {}),
    ...(response.kdfIterations !== undefined ? { kdfIterations: response.kdfIterations } : {}),
    ...(response.publicKey ? { publicKey: response.publicKey } : {}),
  };
}

export async function updateAccountDisplayName(accessToken: string, displayName: string): Promise<SessionUser> {
  const input = updateDisplayNameSchema.parse({ displayName });
  const response = await request("/me", z.object({ user: sessionUserSchema.extend({ createdAt: z.string().datetime() }) }), {
    method: "PATCH",
    headers: { authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(input),
  });
  return response.user;
}

function base64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export async function createGoogleVault(input: { accessToken: string; user: SessionUser; password: string }): Promise<{ session: AuthSession; identity: RecoverableIdentity }> {
  if (input.user.authProvider !== "google" || input.user.fingerprint) throw new ApiError("This account cannot set up an encryption vault", "VAULT_ALREADY_SET", 409);
  const policyError = validatePassword(input.password);
  if (policyError) throw new ApiError(policyError, "WEAK_PASSWORD", 400);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  let backupKey: CryptoKey;
  let identity: RecoverableIdentity;
  let vaultAuthSecret: string;
  try {
    backupKey = await deriveIdentityBackupKey(input.password, salt, DEFAULT_KDF_ITERATIONS);
    identity = await createRecoverableIdentity(backupKey, process.env.NEXT_PUBLIC_FORCE_P256 === "true");
    vaultAuthSecret = await deriveIdentityBackupAuthSecret(input.password, salt, DEFAULT_KDF_ITERATIONS);
  } catch {
    throw new ApiError("Could not create your encrypted identity. No vault data was sent.", "VAULT_CREATE_FAILED", 0);
  }
  const response = await request("/auth/google/vault", z.object({ vault: z.literal(true), user: sessionUserSchema }), {
    method: "POST",
    headers: { authorization: `Bearer ${input.accessToken}` },
    body: JSON.stringify({
      publicKey: bytesToBase64(identity.publicKeyRaw), keyAlg: identity.algorithm,
      fingerprint: identity.fingerprint, kdfSalt: base64Url(salt), kdfIterations: DEFAULT_KDF_ITERATIONS,
      vaultAuthSecret,
      backup: identity.backup,
    }),
  });
  if (response.user.fingerprint !== identity.fingerprint || response.user.keyAlg !== identity.algorithm) {
    throw new ApiError("The server returned vault details that did not match this identity", "IDENTITY_MISMATCH", 500);
  }
  const refreshed = await getCurrentUser(input.accessToken).catch(() => null);
  const currentUser = refreshed?.vault && refreshed.user.fingerprint === identity.fingerprint ? refreshed.user : response.user;
  return { session: { accessToken: input.accessToken, user: currentUser, vault: true }, identity };
}

export async function changeGoogleVaultPassword(input: {
  accessToken: string; user: SessionUser; currentPassword: string; newPassword: string;
}): Promise<void> {
  if (input.user.authProvider !== "google" || !input.user.fingerprint || !input.user.keyAlg) {
    throw new ApiError("A Google encryption vault is required to change this password", "VAULT_REQUIRED", 409);
  }
  const policyError = validatePassword(input.newPassword);
  if (policyError) throw new ApiError(policyError, "WEAK_PASSWORD", 400);
  const metadata = await getCurrentUser(input.accessToken);
  if (!metadata.kdfSalt || !metadata.kdfIterations) throw new ApiError("Encryption recovery data is unavailable", "BACKUP_NOT_FOUND", 404);
  const backup = await request("/identity-backup", backupSchema, { headers: { authorization: `Bearer ${input.accessToken}` } });
  if (backup.alg !== input.user.keyAlg || backup.fingerprint !== input.user.fingerprint) {
    throw new ApiError("The encrypted identity does not match this account", "INVALID_BACKUP", 400);
  }
  let oldVaultAuthSecret: string;
  let newVaultAuthSecret: string;
  let privateKeyBytes: Uint8Array;
  const currentSalt = base64ToBytes(metadata.kdfSalt.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - metadata.kdfSalt.length % 4) % 4));
  try {
    oldVaultAuthSecret = await deriveIdentityBackupAuthSecret(input.currentPassword, currentSalt, metadata.kdfIterations);
    const currentBackupKey = await deriveIdentityBackupKey(input.currentPassword, currentSalt, metadata.kdfIterations);
    privateKeyBytes = await open(currentBackupKey, base64ToBytes(backup.blob), buildIdentityBackupAad(backup.alg, backup.fingerprint, backup.version));
  } catch {
    throw new ApiError("Current encryption password is incorrect", "INVALID_CREDENTIALS", 401);
  }
  const nextSalt = crypto.getRandomValues(new Uint8Array(16));
  try {
    newVaultAuthSecret = await deriveIdentityBackupAuthSecret(input.newPassword, nextSalt, DEFAULT_KDF_ITERATIONS);
    const nextBackupKey = await deriveIdentityBackupKey(input.newPassword, nextSalt, DEFAULT_KDF_ITERATIONS);
    const encrypted = await sealIdentityBackup(nextBackupKey, privateKeyBytes, backup.alg, backup.fingerprint, IDENTITY_BACKUP_VERSION);
    await request("/auth/google/change-vault-password", z.object({ changed: z.literal(true) }), {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}` },
      body: JSON.stringify({
        oldAuthSecret: oldVaultAuthSecret,
        newAuthSecret: newVaultAuthSecret,
        newKdfSalt: base64Url(nextSalt),
        newKdfIterations: DEFAULT_KDF_ITERATIONS,
        newBackup: { alg: backup.alg, fingerprint: backup.fingerprint, blob: bytesToBase64(encrypted), version: IDENTITY_BACKUP_VERSION },
      }),
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("Could not re-encrypt the identity backup. The password was not changed.", "BACKUP_ENCRYPT_FAILED", 0);
  } finally {
    privateKeyBytes.fill(0);
  }
}

export async function restoreGoogleVault(input: { accessToken: string; user: SessionUser; password: string }): Promise<void> {
  if (input.user.authProvider !== "google" || !input.user.fingerprint || !input.user.keyAlg) throw new ApiError("This Google account has no encryption vault to restore", "VAULT_NOT_SET", 409);
  const policyError = validatePassword(input.password);
  if (policyError) throw new ApiError("Could not restore this identity. Check the password and try again.", "RESTORE_FAILED", 400);
  const metadata = await getCurrentUser(input.accessToken);
  if (!metadata.kdfSalt || !metadata.kdfIterations || !metadata.publicKey) throw new ApiError("This account is missing encryption recovery data", "BACKUP_NOT_FOUND", 404);
  const backup = await request("/identity-backup", backupSchema, { headers: { authorization: `Bearer ${input.accessToken}` } });
  if (backup.alg !== input.user.keyAlg || backup.fingerprint !== input.user.fingerprint) throw new ApiError("Could not restore this identity. Check the password and try again.", "RESTORE_FAILED", 400);
  let identity: Awaited<ReturnType<typeof restoreIdentityBackup>>;
  try {
    const salt = base64ToBytes(metadata.kdfSalt.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - metadata.kdfSalt.length % 4) % 4));
    const backupKey = await deriveIdentityBackupKey(input.password, salt, metadata.kdfIterations);
    identity = await restoreIdentityBackup(backup, backupKey, base64ToBytes(metadata.publicKey));
  } catch {
    throw new ApiError("Could not restore this identity. Check the password and try again.", "RESTORE_FAILED", 400);
  }
  try {
    await saveIdentity(identity);
    await setActiveIdentity(identity.fingerprint);
  } catch {
    throw new ApiError("The identity was unlocked, but this browser could not store it. Check browser storage and try again.", "IDENTITY_STORE_FAILED", 0);
  }
}

const googleExchangeSchema = z.object({
  accessToken: z.string().min(1),
  user: sessionUserSchema,
  vault: z.boolean(),
  returnTo: z.string(),
}).passthrough();

export async function exchangeGoogleTicket(ticket: string): Promise<AuthSession & { returnTo: string }> {
  const response = await request("/auth/google/exchange", googleExchangeSchema, {
    method: "POST",
    body: JSON.stringify({ ticket }),
  });
  return { accessToken: response.accessToken, user: response.user, vault: response.vault, returnTo: response.returnTo };
}

export async function loadLocalIdentity(fingerprint?: string) {
  let identity;
  if (fingerprint) identity = await loadIdentityByFingerprint(fingerprint);
  else {
    const { loadExistingIdentity } = await import("../identity/identityStore");
    identity = await loadExistingIdentity();
  }
  return identity ? { algorithm: identity.algorithm, fingerprint: identity.fingerprint, publicKeyBase64: bytesToBase64(identity.publicKeyRaw) } : null;
}

export type LocalIdentity = { algorithm: IdentityAlgorithm; fingerprint: string; publicKeyBase64: string };
