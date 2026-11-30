import { z } from "zod";
import { displayNameSchema } from "@zerocloud/shared";

export const identityAlgorithmSchema = z.enum(["X25519", "P-256"]);
export const authSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const kdfIterationsSchema = z.number().int().min(100_000).max(2_000_000);
export const identityBackupSchema = z.object({
  alg: identityAlgorithmSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  blob: z.string().min(40).max(2800).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  version: z.literal(1),
}).strict();

export const registerBodySchema = z.object({
  email: z.string().trim().email().max(320),
  authSecret: authSecretSchema,
  kdfIterations: kdfIterationsSchema,
  displayName: displayNameSchema,
  publicKey: z.string().min(1).max(256),
  keyAlg: identityAlgorithmSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  backup: identityBackupSchema,
}).strict();

export const loginBodySchema = z.object({
  email: z.string().trim().email().max(320),
  authSecret: authSecretSchema,
}).strict();
export const preloginBodySchema = z.object({ email: z.string().trim().email().max(320) }).strict();
export const changePasswordBodySchema = z.object({
  oldAuthSecret: authSecretSchema,
  newAuthSecret: authSecretSchema,
  newKdfIterations: kdfIterationsSchema,
  newBackup: identityBackupSchema,
}).strict();
export const changeGoogleVaultPasswordBodySchema = z.object({
  oldAuthSecret: authSecretSchema,
  newAuthSecret: authSecretSchema,
  newKdfSalt: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  newKdfIterations: kdfIterationsSchema,
  newBackup: identityBackupSchema,
}).strict();

export const googleExchangeBodySchema = z.object({
  ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
export const googleVaultBodySchema = z.object({
  vaultAuthSecret: authSecretSchema,
  publicKey: z.string().min(1).max(256),
  keyAlg: identityAlgorithmSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  kdfSalt: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  kdfIterations: kdfIterationsSchema,
  backup: identityBackupSchema,
}).strict();
