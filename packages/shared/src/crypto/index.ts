export {
  bytesToBase64,
  base64ToBytes,
  bytesEqual,
  compareBytes,
  concatenate,
  concatBytes,
  toArrayBuffer,
  utf8,
  withLengthPrefix,
} from "./encoding.js";
export { fingerprintPublicKey, formatFingerprint } from "./fingerprint.js";
export { generateIdentityKeyPair, type IdentityKeyPair } from "./identity.js";
export { deriveAccountKeys, deriveIdentityBackupKey, deriveIdentityBackupAuthSecret, normalizeAccountEmail, isValidAuthSecret, createRecoverableIdentity, restoreIdentityBackup, buildIdentityBackupAad, sealIdentityBackup, DEFAULT_KDF_ITERATIONS, KDF_VERSION, IDENTITY_BACKUP_VERSION, type AccountKeys, type IdentityBackup, type RecoverableIdentity } from "./identityBackup.js";
export { deriveSessionKey } from "./handshake.js";
export { buildAad, open, seal, type AadContext } from "./seal.js";
export { AesGcmChunkTransform } from "./chunkCipher.js";
export { buildNearbyAad, sealNearbyControl, openNearbyControl, NearbyReplayGuard, nearbyControlEnvelopeSchema, nearbyControlTypeSchema, nearbyTextPayloadSchema, MAX_NEARBY_CONTROL_BYTES, type NearbyAadContext, type NearbyControlEnvelope, type NearbyControlType } from "./nearby.js";
export {
  generateWorkspaceKey,
  deriveWorkspaceSyncKey,
  deriveWorkspaceNameKey,
  createWorkspaceProofDigest,
  buildWorkspaceOfferAad,
  sealWorkspaceName,
  openWorkspaceName,
  wrapWorkspaceKey,
  unwrapWorkspaceKey,
  sealInviteWorkspaceKey,
  openInviteWorkspaceKey,
} from "./workspace.js";
