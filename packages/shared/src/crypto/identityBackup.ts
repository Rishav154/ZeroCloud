import type { IdentityAlgorithm, IdentityKeyPair } from "../index.js";
import { bytesToBase64, base64ToBytes, concatBytes, toArrayBuffer, utf8 } from "./encoding.js";
import { fingerprintPublicKey } from "./fingerprint.js";
import { generateIdentityKeyPair } from "./identity.js";
import { open } from "./seal.js";

export const DEFAULT_KDF_ITERATIONS = 600_000;
export const IDENTITY_BACKUP_AAD = "zerocloud/v1/identity-backup";
export const IDENTITY_BACKUP_VERSION = 1;
export const KDF_VERSION = 1;

export type AccountKeys = { authSecret: string; backupKey: CryptoKey };
export type IdentityBackup = { alg: IdentityAlgorithm; fingerprint: string; blob: string; version: 1 };
export type RecoverableIdentity = IdentityKeyPair & { fingerprint: string; backup: IdentityBackup };

export async function deriveIdentityBackupKey(password: string, saltBytes: Uint8Array, iterations = DEFAULT_KDF_ITERATIONS): Promise<CryptoKey> {
  if (saltBytes.length !== 16 || !Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) throw new Error("Invalid identity backup key parameters");
  const normalizedPassword = password.normalize("NFKC");
  const passwordKey = await crypto.subtle.importKey("raw", toArrayBuffer(utf8(normalizedPassword)), "PBKDF2", false, ["deriveBits"]);
  const masterBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(saltBytes), iterations }, passwordKey, 256));
  try {
    const masterKey = await crypto.subtle.importKey("raw", toArrayBuffer(masterBytes), "HKDF", false, ["deriveBits"]);
    const backupBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new ArrayBuffer(0), info: toArrayBuffer(utf8("zerocloud/v1/identity-backup")) }, masterKey, 256));
    try { return await crypto.subtle.importKey("raw", toArrayBuffer(backupBytes), "AES-GCM", false, ["encrypt", "decrypt"]); }
    finally { backupBytes.fill(0); }
  } finally { masterBytes.fill(0); }
}

export async function deriveIdentityBackupAuthSecret(password: string, saltBytes: Uint8Array, iterations = DEFAULT_KDF_ITERATIONS): Promise<string> {
  if (saltBytes.length !== 16 || !Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) throw new Error("Invalid identity backup key parameters");
  const normalizedPassword = password.normalize("NFKC");
  const passwordKey = await crypto.subtle.importKey("raw", toArrayBuffer(utf8(normalizedPassword)), "PBKDF2", false, ["deriveBits"]);
  const masterBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(saltBytes), iterations }, passwordKey, 256));
  try {
    const masterKey = await crypto.subtle.importKey("raw", toArrayBuffer(masterBytes), "HKDF", false, ["deriveBits"]);
    const authBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new ArrayBuffer(0), info: toArrayBuffer(utf8("zerocloud/v1/identity-backup-auth")) }, masterKey, 256));
    try { return bytesToBase64(authBytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_"); }
    finally { authBytes.fill(0); }
  } finally { masterBytes.fill(0); }
}

export function normalizeAccountEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function deriveAccountKeys(
  password: string,
  email: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<AccountKeys> {
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error("Invalid key derivation work factor");
  const normalizedPassword = password.normalize("NFKC");
  const normalizedEmail = normalizeAccountEmail(email);
  const salt = await crypto.subtle.digest("SHA-256", toArrayBuffer(concatBytes(utf8("zerocloud/v1/kdf-salt"), utf8(normalizedEmail))));
  const passwordKey = await crypto.subtle.importKey("raw", toArrayBuffer(utf8(normalizedPassword)), "PBKDF2", false, ["deriveBits"]);
  const masterBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, passwordKey, 256));
  try {
    const masterKey = await crypto.subtle.importKey("raw", toArrayBuffer(masterBytes), "HKDF", false, ["deriveBits"]);
    const authBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new ArrayBuffer(0), info: toArrayBuffer(utf8("zerocloud/v1/auth")) }, masterKey, 256));
    const backupBytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new ArrayBuffer(0), info: toArrayBuffer(utf8("zerocloud/v1/identity-backup")) }, masterKey, 256));
    try {
      const backupKey = await crypto.subtle.importKey("raw", backupBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
      return { authSecret: toBase64Url(authBytes), backupKey };
    } finally {
      authBytes.fill(0);
      backupBytes.fill(0);
    }
  } finally {
    masterBytes.fill(0);
  }
}

export function isValidAuthSecret(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function createRecoverableIdentity(backupKey: CryptoKey, forceP256 = false): Promise<RecoverableIdentity> {
  const generated = await generateExtractableIdentity(forceP256);
  const fingerprint = await fingerprintPublicKey(generated.publicKeyRaw);
  let pkcs8: Uint8Array | undefined;
  try {
    pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", generated.privateKey));
    const encrypted = await sealIdentityBackup(backupKey, pkcs8, generated.algorithm, fingerprint, IDENTITY_BACKUP_VERSION);
    const privateKey = await importPrivateKey(generated.algorithm, pkcs8);
    const identity: IdentityKeyPair = {
      algorithm: generated.algorithm,
      privateKey,
      publicKey: generated.publicKey,
      publicKeyRaw: generated.publicKeyRaw,
    };
    await assertEquivalentIdentity(identity, generated.privateKey, generated.publicKeyRaw);
    return {
      ...identity,
      fingerprint,
      backup: { alg: generated.algorithm, fingerprint, blob: bytesToBase64(encrypted), version: IDENTITY_BACKUP_VERSION },
    };
  } finally {
    pkcs8?.fill(0);
  }
}

export async function restoreIdentityBackup(
  backup: Pick<IdentityBackup, "alg" | "fingerprint" | "blob" | "version">,
  backupKey: CryptoKey,
  registeredPublicKeyRaw: Uint8Array,
): Promise<IdentityKeyPair & { fingerprint: string }> {
  if (backup.version !== IDENTITY_BACKUP_VERSION) throw new Error("This identity backup version is unsupported");
  const fingerprint = await fingerprintPublicKey(registeredPublicKeyRaw);
  if (fingerprint !== backup.fingerprint) throw new Error("Identity backup does not match this account");
  const plaintext = open(backupKey, base64ToBytes(backup.blob), buildIdentityBackupAad(backup.alg, fingerprint, backup.version));
  let pkcs8: Uint8Array | undefined;
  try {
    pkcs8 = await plaintext;
    const privateKey = await importPrivateKey(backup.alg, pkcs8);
    const publicKey = await importPublicKey(backup.alg, registeredPublicKeyRaw);
    const identity: IdentityKeyPair = { algorithm: backup.alg, privateKey, publicKey, publicKeyRaw: registeredPublicKeyRaw.slice() };
    await assertEquivalentIdentity(identity, privateKey, registeredPublicKeyRaw);
    return { ...identity, fingerprint };
  } finally {
    pkcs8?.fill(0);
  }
}

export function buildIdentityBackupAad(algorithm: IdentityAlgorithm, fingerprint: string, version: number): Uint8Array {
  if (!Number.isInteger(version) || version < 0 || version > 0xffffffff) throw new Error("Identity backup version is invalid");
  const versionBytes = new Uint8Array(4);
  new DataView(versionBytes.buffer).setUint32(0, version, false);
  return concatBytes(utf8(IDENTITY_BACKUP_AAD), utf8(algorithm), utf8(fingerprint), versionBytes);
}

export async function sealIdentityBackup(
  backupKey: CryptoKey,
  pkcs8: Uint8Array,
  algorithm: IdentityAlgorithm,
  fingerprint: string,
  version = IDENTITY_BACKUP_VERSION,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = toArrayBuffer(pkcs8);
  try {
    const encrypted = await crypto.subtle.encrypt({
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(buildIdentityBackupAad(algorithm, fingerprint, version)),
      tagLength: 128,
    }, backupKey, plaintext);
    return concatBytes(iv, new Uint8Array(encrypted));
  } finally {
    new Uint8Array(plaintext).fill(0);
  }
}

async function generateExtractableIdentity(forceP256: boolean): Promise<IdentityKeyPair> {
  if (!forceP256) {
    try {
      const pair = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]) as CryptoKeyPair;
      return { algorithm: "X25519", privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyRaw: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
    } catch {
      // P-256 is the supported fallback when X25519 is unavailable.
    }
  }
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  return { algorithm: "P-256", privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyRaw: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

async function importPrivateKey(algorithm: IdentityAlgorithm, pkcs8: Uint8Array): Promise<CryptoKey> {
  const params: AlgorithmIdentifier | EcKeyImportParams = algorithm === "X25519" ? { name: "X25519" } : { name: "ECDH", namedCurve: "P-256" };
  return crypto.subtle.importKey("pkcs8", toArrayBuffer(pkcs8), params, false, ["deriveBits"]);
}

async function importPublicKey(algorithm: IdentityAlgorithm, raw: Uint8Array): Promise<CryptoKey> {
  const params: AlgorithmIdentifier | EcKeyImportParams = algorithm === "X25519" ? { name: "X25519" } : { name: "ECDH", namedCurve: "P-256" };
  return crypto.subtle.importKey("raw", toArrayBuffer(raw), params, true, []);
}

async function assertEquivalentIdentity(identity: IdentityKeyPair, privateKey: CryptoKey, publicRaw: Uint8Array): Promise<void> {
  const ephemeral = await generateIdentityKeyPair(identity.algorithm === "P-256");
  const registeredPublic = await importPublicKey(identity.algorithm, publicRaw);
  const left = new Uint8Array(await crypto.subtle.deriveBits({ name: identity.algorithm === "X25519" ? "X25519" : "ECDH", public: ephemeral.publicKey } as EcdhKeyDeriveParams, privateKey, 256));
  const right = new Uint8Array(await crypto.subtle.deriveBits({ name: identity.algorithm === "X25519" ? "X25519" : "ECDH", public: registeredPublic } as EcdhKeyDeriveParams, ephemeral.privateKey, 256));
  try {
    if (!equalBytes(left, right)) throw new Error("Identity key verification failed");
  } finally {
    left.fill(0);
    right.fill(0);
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return difference === 0;
}

function toBase64Url(value: Uint8Array): string {
  return bytesToBase64(value).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
