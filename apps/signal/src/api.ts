import argon2 from "argon2";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import rateLimit from "express-rate-limit";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { requireSession, createSessionToken } from "./auth/session.js";
import type { WorkspaceHub } from "./workspaceHub.js";
import { changeGoogleVaultPasswordBodySchema, changePasswordBodySchema, googleExchangeBodySchema, googleVaultBodySchema, loginBodySchema, preloginBodySchema, registerBodySchema } from "./auth/schemas.js";
import {
  clearGoogleFlowCookie,
  createGoogleFlow,
  GOOGLE_AUTHORIZATION_ENDPOINT,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_JWKS_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  googleCodeChallenge,
  readCookie,
  serializeGoogleFlowCookie,
  signGoogleFlowCookie,
  verifyGoogleFlowCookie,
} from "./auth/googleOAuth.js";
import {
  acceptInviteBodySchema,
  createInviteBodySchema,
  createWorkspaceBodySchema,
  rotateWorkspaceBodySchema,
  removeMemberWithRotationBodySchema,
  updateMemberRoleBodySchema,
  workspaceIdSchema,
} from "./workspaces/schemas.js";
import { updateDisplayNameSchema, type WorkspaceMemberDirectory } from "@zerocloud/shared";
import { logger } from "./logging.js";
import { issueIceServers, type IceConfig } from "./iceServers.js";

const dummyAuthHash = argon2.hash("zerocloud-invalid-login-dummy-secret", { type: argon2.argon2id });

export type ApiConfig = {
  JWT_SECRET: string;
  GOOGLE_AUTH_ENABLED?: boolean;
  GOOGLE_CLIENT_ID?: string | undefined;
  GOOGLE_CLIENT_SECRET?: string | undefined;
  GOOGLE_REDIRECT_URI?: string | undefined;
  WEB_ORIGIN?: string | undefined;
  GOOGLE_JWKS?: JWTVerifyGetKey | undefined;
  GOOGLE_FETCH?: typeof fetch | undefined;
  ICE_FETCH?: typeof fetch | undefined;
} & Partial<IceConfig>;

function errorResponse(
  response: Response,
  status: number,
  code: string,
  message: string,
): void {
  response.status(status).json({ error: { code, message } });
}

function authenticatedUserId(response: Response): string {
  const userId = (response.locals as { authUserId?: unknown }).authUserId;
  if (typeof userId !== "string")
    throw new Error("Authenticated user is missing");
  return userId;
}

function validatedBody<T extends z.ZodType>(
  schema: T,
  request: Request,
  response: Response,
): z.infer<T> | null {
  const parsed = schema.safeParse(request.body);
  if (parsed.success) return parsed.data;
  errorResponse(response, 400, "INVALID_REQUEST", "Request body is invalid");
  return null;
}

function getRawPublicKey(
  encoded: string,
  algorithm: "X25519" | "P-256",
): Buffer | null {
  try {
    const key = Buffer.from(encoded, "base64");
    const expectedLength = algorithm === "X25519" ? 32 : 65;
    if (key.length !== expectedLength || key.toString("base64") !== encoded) {
      return null;
    }
    return key;
  } catch {
    return null;
  }
}

function normalizedEmail(email: string): string {
  return email.trim().toLowerCase();
}

function uniqueViolation(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
  ) {
    return error.constraint;
  }
  return null;
}

function failureHandler(
  error: unknown,
  _request: Request,
  response: Response,
  _next: NextFunction,
): void {
  void _next;
  if (error instanceof z.ZodError) {
    errorResponse(response, 400, "INVALID_REQUEST", "Request is invalid");
    return;
  }
  logger.error(
    { err: error, requestId: response.getHeader("x-request-id") },
    "api request failed",
  );
  errorResponse(
    response,
    500,
    "INTERNAL_ERROR",
    "The request could not be completed",
  );
}

export function createApiRouter(
  pool: Pool,
  config: ApiConfig,
  workspaceHub?: WorkspaceHub,
): Router {
  const router = Router();
  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  const session = requireSession(config.JWT_SECRET);
  const authLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response) => {
      errorResponse(
        response,
        429,
        "RATE_LIMITED",
        "Too many authentication attempts",
      );
    },
  });
  const preloginLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response) => errorResponse(response, 429, "RATE_LIMITED", "Too many prelogin attempts"),
  });
  const googleLimiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response) => errorResponse(response, 429, "RATE_LIMITED", "Too many Google sign-in attempts"),
  });
  const backupIpLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const passwordChangeIpLimiter = rateLimit({
    windowMs: 60 * 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response) => errorResponse(response, 429, "RATE_LIMITED", "Too many password change attempts. Try again later."),
  });
  const profileUpdateIpLimiter = rateLimit({
    windowMs: 60 * 60_000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_request, response) => errorResponse(response, 429, "RATE_LIMITED", "Too many profile updates. Try again later."),
  });
  const userWindows = new Map<string, { start: number; count: number }>();
  function perUserLimit(limit: number, windowMs: number, message: string) {
    return (request: Request, response: Response, next: NextFunction): void => {
      const userId = (response.locals as { authUserId?: string }).authUserId;
      if (!userId) { errorResponse(response, 401, "UNAUTHORIZED", "Authentication required"); return; }
      const key = `${request.path}:${userId}`;
      const now = Date.now();
      const current = userWindows.get(key);
      if (!current || now - current.start >= windowMs) userWindows.set(key, { start: now, count: 1 });
      else if (current.count >= limit) { errorResponse(response, 429, "RATE_LIMITED", message); return; }
      else current.count += 1;
      next();
    };
  }

  const authRouter = Router();
  authRouter.use("/google", googleLimiter);
  const googleJwks = config.GOOGLE_JWKS ?? (
    config.GOOGLE_AUTH_ENABLED ? createRemoteJWKSet(new URL(GOOGLE_JWKS_ENDPOINT)) : null
  );
  const googleFetch = config.GOOGLE_FETCH ?? fetch;
  const googleWebOrigin = config.WEB_ORIGIN?.replace(/\/$/, "") ?? "";

  function googleEnabled(response: Response): boolean {
    if (config.GOOGLE_AUTH_ENABLED && config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET && config.GOOGLE_REDIRECT_URI && googleWebOrigin) return true;
    errorResponse(response, 404, "GOOGLE_AUTH_DISABLED", "Google sign-in is unavailable");
    return false;
  }

  function googleCookieSecure(): boolean {
    return config.GOOGLE_REDIRECT_URI ? new URL(config.GOOGLE_REDIRECT_URI).protocol === "https:" : false;
  }

  function googlePageRedirect(error?: string, ticket?: string, channelName?: string | null): string {
    const hash = new URLSearchParams();
    if (error) hash.set("error", error);
    if (ticket) hash.set("ticket", ticket);
    if (channelName) hash.set("channel", channelName);
    return `${googleWebOrigin}/auth/google${hash.size ? `#${hash.toString()}` : ""}`;
  }

  authRouter.get("/google/start", (request, response) => {
    if (!googleEnabled(response)) return;
    const returnTo = typeof request.query.returnTo === "string" ? request.query.returnTo : null;
    const channelName = typeof request.query.channel === "string" ? request.query.channel : null;
    let flow;
    try {
      flow = createGoogleFlow(returnTo, channelName);
    } catch {
      errorResponse(response, 400, "INVALID_REQUEST", "Google sign-in request is invalid");
      return;
    }
    const cookie = signGoogleFlowCookie(flow, config.JWT_SECRET);
    response.append("Set-Cookie", serializeGoogleFlowCookie(cookie, googleCookieSecure()));
    const authorization = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
    authorization.search = new URLSearchParams({
      client_id: config.GOOGLE_CLIENT_ID!,
      redirect_uri: config.GOOGLE_REDIRECT_URI!,
      response_type: "code",
      scope: "openid email profile",
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: googleCodeChallenge(flow.codeVerifier),
      code_challenge_method: "S256",
    }).toString();
    response.redirect(authorization.toString());
  });

  authRouter.get("/google/callback", async (request, response) => {
    if (!googleEnabled(response)) return;
    response.append("Set-Cookie", clearGoogleFlowCookie(googleCookieSecure()));
    const fail = (code: string): void => { response.redirect(googlePageRedirect(code)); };
    if (typeof request.query.error === "string") {
      fail("google_sign_in_cancelled");
      return;
    }
    const state = typeof request.query.state === "string" ? request.query.state : "";
    const code = typeof request.query.code === "string" ? request.query.code : "";
    const cookie = readCookie(request.headers.cookie, GOOGLE_FLOW_COOKIE);
    const flow = verifyGoogleFlowCookie(cookie, config.JWT_SECRET);
    if (!flow || !state || !code || state !== flow.state) {
      fail("google_sign_in_failed");
      return;
    }
    try {
      const tokenResponse = await googleFetch(GOOGLE_TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: config.GOOGLE_CLIENT_ID!,
          client_secret: config.GOOGLE_CLIENT_SECRET!,
          redirect_uri: config.GOOGLE_REDIRECT_URI!,
          grant_type: "authorization_code",
          code_verifier: flow.codeVerifier,
        }),
        cache: "no-store",
      });
      if (!tokenResponse.ok) throw new Error("Google token exchange failed");
      const tokenPayload: unknown = await tokenResponse.json();
      const parsedToken = z.object({ id_token: z.string().min(1) }).passthrough().safeParse(tokenPayload);
      if (!parsedToken.success || !googleJwks) throw new Error("Google token response is invalid");
      const verified = await jwtVerify(parsedToken.data.id_token, googleJwks, {
        algorithms: ["RS256"],
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: config.GOOGLE_CLIENT_ID!,
      });
      const claims = verified.payload;
      if (
        claims.nonce !== flow.nonce || claims.email_verified !== true ||
        claims.aud !== config.GOOGLE_CLIENT_ID ||
        typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 255 ||
        typeof claims.email !== "string" || !z.string().email().safeParse(claims.email).success ||
        (claims.name !== undefined && typeof claims.name !== "string")
      ) throw new Error("Google identity claims are invalid");
      const rawTicket = randomBytes(32).toString("base64url");
      const ticketId = randomUUID();
      const ticketHash = createHash("sha256").update(Buffer.from(rawTicket, "base64url")).digest();
      const displayName = (typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : claims.email).slice(0, 80);
      await pool.query(
        `INSERT INTO oauth_tickets (id, ticket_hash, google_sub, email, display_name, return_to, channel_name, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '5 minutes')`,
        [ticketId, ticketHash, claims.sub, normalizedEmail(claims.email), displayName, flow.returnTo, flow.channelName],
      );
      response.redirect(googlePageRedirect(undefined, rawTicket, flow.channelName));
    } catch {
      fail("google_sign_in_failed");
    }
  });

  authRouter.post("/google/exchange", async (request, response) => {
    if (!googleEnabled(response)) return;
    const body = validatedBody(googleExchangeBodySchema, request, response);
    if (!body) return;
    const ticketBytes = Buffer.from(body.ticket, "base64url");
    if (ticketBytes.length !== 32 || ticketBytes.toString("base64url") !== body.ticket) {
      errorResponse(response, 400, "INVALID_OAUTH_TICKET", "Google sign-in ticket is invalid or expired");
      return;
    }
    const ticketHash = createHash("sha256").update(ticketBytes).digest();
    const client = await pool.connect();
    let account: {
      id: string; email: string; display_name: string; auth_provider: string;
      fingerprint: string | null; key_alg: "X25519" | "P-256" | null;
      public_key: Buffer | null; kdf_salt: Buffer | null; kdf_iterations: number; token_version: number;
    } | null = null;
    let returnTo = "/workspaces";
    let emailCollision = false;
    try {
      await client.query("BEGIN");
      const foundTicket = await client.query<{ id: string }>("SELECT id FROM oauth_tickets WHERE ticket_hash = $1", [ticketHash]);
      const ticketId = foundTicket.rows[0]?.id;
      if (!ticketId) {
        await client.query("ROLLBACK");
        errorResponse(response, 400, "INVALID_OAUTH_TICKET", "Google sign-in ticket is invalid or expired");
        return;
      }
      const consumed = await client.query<{
        google_sub: string; email: string; display_name: string; return_to: string;
      }>(
        `UPDATE oauth_tickets SET used_at = now()
         WHERE id = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING google_sub, email, display_name, return_to`,
        [ticketId],
      );
      const ticket = consumed.rows[0];
      if (!ticket) {
        await client.query("ROLLBACK");
        errorResponse(response, 400, "INVALID_OAUTH_TICKET", "Google sign-in ticket is invalid or expired");
        return;
      }
      returnTo = ticket.return_to;
      // Serialize first sign-ins for the same Google subject before checking or inserting the user.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [ticket.google_sub]);
      const selectAccount = async () => client.query<NonNullable<typeof account>>(
        `SELECT id, email, display_name, auth_provider, fingerprint, key_alg, public_key, kdf_salt, kdf_iterations, token_version
         FROM users WHERE google_sub = $1 FOR UPDATE`,
        [ticket.google_sub],
      );
      let existing = await selectAccount();
      if (!existing.rows[0]) {
        await client.query("SAVEPOINT google_account_insert");
        try {
          const inserted = await client.query<NonNullable<typeof account>>(
            `INSERT INTO users (id, email, display_name, auth_provider, google_sub, email_verified)
             VALUES ($1, $2, $3, 'google', $4, true)
             ON CONFLICT (google_sub) DO NOTHING
             RETURNING id, email, display_name, auth_provider, fingerprint, key_alg, public_key, kdf_salt, kdf_iterations, token_version`,
            [randomUUID(), ticket.email, ticket.display_name, ticket.google_sub],
          );
          await client.query("RELEASE SAVEPOINT google_account_insert");
          if (inserted.rows[0]) existing = inserted;
          else existing = await selectAccount();
        } catch (error) {
          if (uniqueViolation(error) !== "users_email_key") throw error;
          await client.query("ROLLBACK TO SAVEPOINT google_account_insert");
          await client.query("RELEASE SAVEPOINT google_account_insert");
          emailCollision = true;
        }
      }
      account = existing.rows[0] ?? null;
      if (account && account.auth_provider === "google" && account.email !== ticket.email) {
        await client.query("SAVEPOINT google_email_update");
        try {
          const updated = await client.query("UPDATE users SET email = $2, email_verified = true WHERE id = $1", [account.id, ticket.email]);
          await client.query("RELEASE SAVEPOINT google_email_update");
          if (updated.rowCount === 1) account.email = ticket.email;
        } catch (error) {
          if (uniqueViolation(error) !== "users_email_key") throw error;
          await client.query("ROLLBACK TO SAVEPOINT google_email_update");
          await client.query("RELEASE SAVEPOINT google_email_update");
          logger.warn({ event: "google-email-update-collision" }, "Google account email update skipped because another account uses it");
        }
      }
      if (!account && !emailCollision) throw new Error("Google account could not be created");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (emailCollision || !account) {
      errorResponse(response, 409, "ACCOUNT_EXISTS", "An account with this email already exists. Sign in with your password.");
      return;
    }
    const vault = account.fingerprint !== null && account.key_alg !== null && account.public_key !== null && account.kdf_salt !== null;
    const accessToken = await createSessionToken(account.id, config.JWT_SECRET, account.token_version);
    response.json({
      accessToken,
      user: {
        id: account.id,
        email: account.email,
        displayName: account.display_name,
        authProvider: "google",
        fingerprint: account.fingerprint,
        keyAlg: account.key_alg,
      },
      vault,
      returnTo,
      ...(vault ? {
        publicKey: account.public_key!.toString("base64"),
        keyAlg: account.key_alg,
        fingerprint: account.fingerprint,
        kdfSalt: account.kdf_salt!.toString("base64url"),
        kdfIterations: account.kdf_iterations,
      } : {}),
    });
  });

  type RotationMember = {
    user_id: string;
    display_name: string;
    role: "owner" | "editor" | "viewer";
    fingerprint: string;
    public_key: Buffer;
    key_alg: "X25519" | "P-256";
  };
  type RotationOutcome =
    | { kind: "ok"; version: number }
    | { kind: "members-changed"; members: RotationMember[] }
    | { kind: "error"; status: number; code: string; message: string };

  async function rotateWorkspace(
    workspaceId: string,
    actorId: string,
    body: z.infer<typeof rotateWorkspaceBodySchema>,
    removeUserId: string | undefined,
  ): Promise<RotationOutcome> {
    const client = await pool.connect();
    let committedVersion: number | null = null;
    try {
      await client.query("BEGIN");
      const locked = await client.query<{
        current_key_version: number;
        owner_id: string;
        role: string | null;
      }>(
        `SELECT w.current_key_version, w.owner_id, m.role
         FROM workspaces w
         LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
         WHERE w.id = $1
         FOR UPDATE OF w`,
        [workspaceId, actorId],
      );
      const workspace = locked.rows[0];
      if (!workspace || !workspace.role) {
        await client.query("ROLLBACK");
        return {
          kind: "error",
          status: 404,
          code: "NOT_FOUND",
          message: "Workspace not found",
        };
      }
      if (workspace.role !== "owner") {
        await client.query("ROLLBACK");
        return {
          kind: "error",
          status: 403,
          code: "FORBIDDEN",
          message: "Only the workspace owner can rotate the key",
        };
      }
      if (removeUserId === workspace.owner_id) {
        await client.query("ROLLBACK");
        return {
          kind: "error",
          status: 409,
          code: "OWNER_CANNOT_BE_REMOVED",
          message: "The workspace owner cannot be removed",
        };
      }
      if (body.newVersion !== workspace.current_key_version + 1) {
        await client.query("ROLLBACK");
        return {
          kind: "error",
          status: 409,
          code: "KEY_VERSION_MISMATCH",
          message: "The new key version must increment the current version",
        };
      }
      const currentMembers = await client.query<RotationMember>(
        `SELECT u.id AS user_id, u.display_name, m.role, u.fingerprint,
                u.public_key, u.key_alg
         FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = $1
         ORDER BY m.joined_at, u.display_name`,
        [workspaceId],
      );
      const members = currentMembers.rows;
      if (
        removeUserId &&
        !members.some((member) => member.user_id === removeUserId)
      ) {
        await client.query("ROLLBACK");
        return {
          kind: "error",
          status: 404,
          code: "NOT_FOUND",
          message: "Workspace member not found",
        };
      }
      const expectedIds = members
        .filter((member) => member.user_id !== removeUserId)
        .map((member) => member.user_id);
      const actualIds = body.wrappedKeys.map((entry) => entry.userId);
      const actualSet = new Set(actualIds);
      if (
        actualIds.length !== expectedIds.length ||
        actualSet.size !== actualIds.length ||
        expectedIds.some((id) => !actualSet.has(id))
      ) {
        await client.query("ROLLBACK");
        return { kind: "members-changed", members };
      }

      if (removeUserId) {
        await client.query(
          "DELETE FROM workspace_keys WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, removeUserId],
        );
        await client.query(
          "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, removeUserId],
        );
      }
      for (const wrapped of body.wrappedKeys) {
        await client.query(
          `INSERT INTO workspace_keys
             (workspace_id, user_id, key_version, wrapped_key, wrapper_user_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [workspaceId, wrapped.userId, body.newVersion, wrapped.wrappedKey, actorId],
        );
      }
      await client.query(
        `UPDATE workspaces
         SET current_key_version = $2, name_sealed = $3, needs_rotation = false
         WHERE id = $1`,
        [workspaceId, body.newVersion, body.nameSealed],
      );
      await client.query(
        `UPDATE invites SET revoked_at = now()
         WHERE workspace_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
        [workspaceId],
      );
      await client.query("COMMIT");
      committedVersion = body.newVersion;
      return { kind: "ok", version: committedVersion };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  function sendRotationOutcome(
    response: Response,
    outcome: RotationOutcome,
    workspaceId: string,
    removeUserId?: string,
  ): void {
    if (outcome.kind === "error") {
      errorResponse(response, outcome.status, outcome.code, outcome.message);
      return;
    }
    if (outcome.kind === "members-changed") {
      response.status(409).json({
        code: "MEMBERS_CHANGED",
        message: "The workspace membership changed during key rotation",
        members: outcome.members.map((member) => ({
          userId: member.user_id,
          displayName: member.display_name,
          role: member.role,
          fingerprint: member.fingerprint,
          publicKey: member.public_key.toString("base64"),
          keyAlg: member.key_alg,
        })),
      });
      return;
    }
    workspaceHub?.keyRotated(workspaceId, outcome.version);
    if (removeUserId) workspaceHub?.removeMember(workspaceId, removeUserId);
    response.json({ version: outcome.version, needsRotation: false });
  }

  authRouter.post("/prelogin", preloginLimiter, async (request, response) => {
    const body = validatedBody(preloginBodySchema, request, response);
    if (!body) return;
    const result = await pool.query<{ kdf_iterations: number }>(
      "SELECT kdf_iterations FROM users WHERE email = $1",
      [normalizedEmail(body.email)],
    );
    response.json({ kdfIterations: result.rows[0]?.kdf_iterations ?? 600_000, kdfVersion: 1 });
  });

  authRouter.post("/register", authLimiter, async (request, response) => {
    const body = validatedBody(registerBodySchema, request, response);
    if (!body) return;
    const publicKey = getRawPublicKey(body.publicKey, body.keyAlg);
    if (!publicKey) {
      errorResponse(
        response,
        400,
        "INVALID_PUBLIC_KEY",
        "Public key is invalid for this algorithm",
      );
      return;
    }
    const fingerprint = createHash("sha256").update(publicKey).digest("hex");
    if (fingerprint !== body.fingerprint) {
      errorResponse(
        response,
        400,
        "FINGERPRINT_MISMATCH",
        "Fingerprint does not match the public key",
      );
      return;
    }
    if (body.backup.alg !== body.keyAlg || body.backup.fingerprint !== fingerprint || body.backup.version !== 1 || Buffer.from(body.backup.blob, "base64").toString("base64") !== body.backup.blob || Buffer.from(body.backup.blob, "base64").length > 2048) {
      errorResponse(response, 400, "INVALID_BACKUP", "Identity backup is invalid");
      return;
    }
    const userId = randomUUID();
    const passwordHash = await argon2.hash(body.authSecret, {
      type: argon2.argon2id,
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO users (id, email, display_name, password_hash, public_key, key_alg, fingerprint, kdf_iterations)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          userId,
          normalizedEmail(body.email),
          body.displayName,
          passwordHash,
          publicKey,
          body.keyAlg,
          fingerprint,
          body.kdfIterations,
        ],
      );
      await client.query(
        `INSERT INTO identity_backups (user_id, alg, fingerprint, blob, version) VALUES ($1, $2, $3, $4, $5)`,
        [userId, body.backup.alg, body.backup.fingerprint, body.backup.blob, body.backup.version],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      const constraint = uniqueViolation(error);
      if (constraint === "users_email_key") {
        errorResponse(
          response,
          409,
          "EMAIL_EXISTS",
          "An account with this email already exists",
        );
        return;
      }
      if (constraint === "users_fingerprint_key") {
        errorResponse(response, 409, "IDENTITY_CONFLICT", "Could not create account with this identity");
        return;
      }
      throw error;
    } finally {
      client.release();
    }
    const accessToken = await createSessionToken(userId, config.JWT_SECRET, 0);
    response.status(201).json({
      accessToken,
      vault: true,
      user: {
        id: userId,
        email: normalizedEmail(body.email),
        displayName: body.displayName,
        authProvider: "password",
        fingerprint,
        keyAlg: body.keyAlg,
      },
    });
  });

  authRouter.post("/login", authLimiter, async (request, response) => {
    const body = validatedBody(loginBodySchema, request, response);
    if (!body) return;
    const result = await pool.query<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string | null;
      fingerprint: string | null;
      key_alg: "X25519" | "P-256" | null;
      kdf_iterations: number;
      token_version: number;
      public_key: Buffer;
      has_backup: boolean;
    }>(
      `SELECT u.id, u.email, u.display_name, u.password_hash, u.fingerprint, u.key_alg,
              u.kdf_iterations, u.token_version, u.public_key,
              EXISTS (SELECT 1 FROM identity_backups b WHERE b.user_id = u.id) AS has_backup
       FROM users u WHERE u.email = $1`,
      [normalizedEmail(body.email)],
    );
    const user = result.rows[0];
    const valid = user?.password_hash
      ? await argon2.verify(user.password_hash, body.authSecret)
      : await argon2.verify(await dummyAuthHash, body.authSecret);
    if (!user || !valid) {
      errorResponse(
        response,
        401,
        "INVALID_CREDENTIALS",
        "Invalid credentials",
      );
      return;
    }
    const accessToken = await createSessionToken(user.id, config.JWT_SECRET, user.token_version);
    response.json({
      accessToken,
      vault: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        authProvider: "password",
        fingerprint: user.fingerprint,
        keyAlg: user.key_alg,
      },
      hasBackup: user.has_backup,
      kdfIterations: user.kdf_iterations,
      publicKey: user.public_key.toString("base64"),
      keyAlg: user.key_alg,
      fingerprint: user.fingerprint,
    });
  });

  router.use("/auth", authRouter);
  router.use(session);
  router.use(async (_request, response, next) => {
    const userId = authenticatedUserId(response);
    const result = await pool.query<{ token_version: number }>("SELECT token_version FROM users WHERE id = $1", [userId]);
    const sessionVersion = (response.locals as { tokenVersion?: number }).tokenVersion;
    if (!result.rows[0] || result.rows[0].token_version !== sessionVersion) {
      errorResponse(response, 401, "UNAUTHORIZED", "Invalid or expired session");
      return;
    }
    next();
  });

  router.post("/auth/logout", async (_request, response) => {
    await pool.query("UPDATE users SET token_version = token_version + 1 WHERE id = $1", [authenticatedUserId(response)]);
    response.sendStatus(204);
  });

  router.get("/ice-servers", perUserLimit(30, 60_000, "Too many ICE credential requests"), async (_request, response) => {
    try {
      const iceConfig: IceConfig = {
        ICE_MODE: config.ICE_MODE ?? "disabled",
        ICE_STUN_URLS: config.ICE_STUN_URLS ?? "stun:stun.l.google.com:19302",
        TURN_URLS: config.TURN_URLS ?? "",
        ...(config.CLOUDFLARE_TURN_KEY_ID ? { CLOUDFLARE_TURN_KEY_ID: config.CLOUDFLARE_TURN_KEY_ID } : {}),
        ...(config.CLOUDFLARE_TURN_API_TOKEN ? { CLOUDFLARE_TURN_API_TOKEN: config.CLOUDFLARE_TURN_API_TOKEN } : {}),
        ...(config.TURN_USERNAME ? { TURN_USERNAME: config.TURN_USERNAME } : {}),
        ...(config.TURN_CREDENTIAL ? { TURN_CREDENTIAL: config.TURN_CREDENTIAL } : {}),
      };
      const result = await issueIceServers(iceConfig, config.ICE_FETCH ?? fetch, 900);
      response.json({ iceServers: result.iceServers, ttlSeconds: result.ttlSeconds });
    } catch {
      errorResponse(response, 503, "ICE_UNAVAILABLE", "ICE servers are temporarily unavailable");
    }
  });

  router.post("/auth/google/vault", perUserLimit(5, 60 * 60_000, "Too many vault setup attempts"), async (request, response) => {
    const body = validatedBody(googleVaultBodySchema, request, response);
    if (!body) return;
    const publicKey = getRawPublicKey(body.publicKey, body.keyAlg);
    const salt = Buffer.from(body.kdfSalt, "base64url");
    if (!publicKey || publicKey.toString("base64") !== body.publicKey || salt.length !== 16 || salt.toString("base64url") !== body.kdfSalt) {
      errorResponse(response, 400, "INVALID_VAULT", "Encryption vault data is invalid");
      return;
    }
    const fingerprint = createHash("sha256").update(publicKey).digest("hex");
    if (fingerprint !== body.fingerprint || body.backup.alg !== body.keyAlg || body.backup.fingerprint !== fingerprint || body.backup.version !== 1 || Buffer.from(body.backup.blob, "base64").toString("base64") !== body.backup.blob || Buffer.from(body.backup.blob, "base64").length > 2048) {
      errorResponse(response, 400, "INVALID_VAULT", "Encryption vault data is invalid");
      return;
    }
    const userId = authenticatedUserId(response);
    const vaultPasswordHash = await argon2.hash(body.vaultAuthSecret, { type: argon2.argon2id });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const user = await client.query<{ email: string; display_name: string; auth_provider: string; fingerprint: string | null }>(
        "SELECT email, display_name, auth_provider, fingerprint FROM users WHERE id = $1 FOR UPDATE", [userId],
      );
      const account = user.rows[0];
      if (!account || account.auth_provider !== "google" || account.fingerprint !== null) {
        await client.query("ROLLBACK");
        errorResponse(response, 409, "VAULT_ALREADY_SET", "This Google account already has an encryption vault");
        return;
      }
      await client.query(
        "UPDATE users SET public_key = $2, key_alg = $3, fingerprint = $4, kdf_salt = $5, kdf_iterations = $6, vault_password_hash = $7 WHERE id = $1",
        [userId, publicKey, body.keyAlg, fingerprint, salt, body.kdfIterations, vaultPasswordHash],
      );
      await client.query(
        "INSERT INTO identity_backups (user_id, alg, fingerprint, blob, version) VALUES ($1, $2, $3, $4, $5)",
        [userId, body.backup.alg, body.backup.fingerprint, body.backup.blob, body.backup.version],
      );
      await client.query("COMMIT");
      response.status(201).json({
        vault: true,
        kdfSalt: body.kdfSalt,
        kdfIterations: body.kdfIterations,
        user: { id: userId, email: account.email, displayName: account.display_name, authProvider: "google", fingerprint, keyAlg: body.keyAlg },
      });
    } catch (error) {
      await client.query("ROLLBACK");
      if (uniqueViolation(error) === "users_fingerprint_key") {
        errorResponse(response, 409, "IDENTITY_CONFLICT", "Could not create an encryption vault with this identity");
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  });

  router.post("/auth/google/change-vault-password", passwordChangeIpLimiter, perUserLimit(5, 60 * 60_000, "Too many encryption password change attempts. Try again later."), async (request, response) => {
    const body = validatedBody(changeGoogleVaultPasswordBodySchema, request, response);
    if (!body) return;
    const userId = authenticatedUserId(response);
    const salt = Buffer.from(body.newKdfSalt, "base64url");
    const blob = Buffer.from(body.newBackup.blob, "base64");
    if (salt.length !== 16 || salt.toString("base64url") !== body.newKdfSalt || blob.toString("base64") !== body.newBackup.blob || blob.length > 2048) {
      errorResponse(response, 400, "INVALID_VAULT", "Encryption vault data is invalid");
      return;
    }
    const currentResult = await pool.query<{
      auth_provider: string; vault_password_hash: string | null; fingerprint: string | null; key_alg: "X25519" | "P-256" | null;
    }>("SELECT auth_provider, vault_password_hash, fingerprint, key_alg FROM users WHERE id = $1", [userId]);
    const current = currentResult.rows[0];
    if (!current || current.auth_provider !== "google" || !current.fingerprint || !current.key_alg || body.newBackup.fingerprint !== current.fingerprint || body.newBackup.alg !== current.key_alg) {
      errorResponse(response, 409, "VAULT_REQUIRED", "A Google encryption vault is required to change its password");
      return;
    }
    // Older Google vaults predate the stored verifier. Their first change is gated by
    // client-side authenticated decryption; this request enrolls a server verifier.
    if (current.vault_password_hash && !(await argon2.verify(current.vault_password_hash, body.oldAuthSecret))) {
      errorResponse(response, 401, "INVALID_CREDENTIALS", "Current encryption password is incorrect");
      return;
    }
    const nextPasswordHash = await argon2.hash(body.newAuthSecret, { type: argon2.argon2id });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE users SET vault_password_hash = $2, kdf_salt = $3, kdf_iterations = $4 WHERE id = $1",
        [userId, nextPasswordHash, salt, body.newKdfIterations],
      );
      const backupUpdated = await client.query(
        "UPDATE identity_backups SET alg = $2, fingerprint = $3, blob = $4, version = $5, updated_at = now() WHERE user_id = $1",
        [userId, body.newBackup.alg, body.newBackup.fingerprint, body.newBackup.blob, body.newBackup.version],
      );
      if (backupUpdated.rowCount !== 1) throw new Error("Identity backup row is missing");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    response.json({ changed: true });
  });

  const requireVault = async (_request: Request, response: Response, next: NextFunction): Promise<void> => {
    const result = await pool.query<{ fingerprint: string | null }>(
      "SELECT fingerprint FROM users WHERE id = $1",
      [authenticatedUserId(response)],
    );
    if (!result.rows[0]?.fingerprint) {
      errorResponse(response, 409, "VAULT_REQUIRED", "A ZeroCloud encryption vault is required for workspace access");
      return;
    }
    next();
  };
  router.use("/workspaces", requireVault);

  router.get("/identity-backup", backupIpLimiter, perUserLimit(10, 60 * 60_000, "Too many identity backup requests"), async (_request, response) => {
    const result = await pool.query<{ alg: "X25519" | "P-256"; fingerprint: string; blob: string; version: number }>(
      "SELECT alg, fingerprint, blob, version FROM identity_backups WHERE user_id = $1",
      [authenticatedUserId(response)],
    );
    const backup = result.rows[0];
    if (!backup) { errorResponse(response, 404, "BACKUP_NOT_FOUND", "Identity backup is unavailable"); return; }
    response.json(backup);
  });

  router.post("/auth/change-password", passwordChangeIpLimiter, perUserLimit(5, 60 * 60_000, "Too many password change attempts. Try again later."), async (request, response) => {
    const body = validatedBody(changePasswordBodySchema, request, response);
    if (!body) return;
    const userId = authenticatedUserId(response);
    if (Buffer.from(body.newBackup.blob, "base64").toString("base64") !== body.newBackup.blob || Buffer.from(body.newBackup.blob, "base64").length > 2048) {
      errorResponse(response, 400, "INVALID_BACKUP", "Identity backup is invalid");
      return;
    }
    const current = await pool.query<{ password_hash: string | null; kdf_iterations: number; token_version: number; key_alg: "X25519" | "P-256" | null; fingerprint: string | null; auth_provider: string }>(
      "SELECT password_hash, kdf_iterations, token_version, key_alg, fingerprint, auth_provider FROM users WHERE id = $1",
      [userId],
    );
    const user = current.rows[0];
    const validOldSecret = user?.auth_provider === "password" && user.password_hash
      ? await argon2.verify(user.password_hash, body.oldAuthSecret)
      : await argon2.verify(await dummyAuthHash, body.oldAuthSecret);
    if (!user || user.auth_provider !== "password" || !validOldSecret || !user.key_alg || !user.fingerprint) {
      errorResponse(response, 401, "INVALID_CREDENTIALS", "Current password is incorrect");
      return;
    }
    if (body.newBackup.alg !== user.key_alg || body.newBackup.fingerprint !== user.fingerprint) {
      errorResponse(response, 400, "INVALID_BACKUP", "Identity backup is invalid");
      return;
    }
    const passwordHash = await argon2.hash(body.newAuthSecret, { type: argon2.argon2id });
    const client = await pool.connect();
    let newVersion = user.token_version + 1;
    try {
      await client.query("BEGIN");
      const updated = await client.query<{ token_version: number }>("UPDATE users SET password_hash = $2, kdf_iterations = $3, token_version = token_version + 1 WHERE id = $1 RETURNING token_version", [userId, passwordHash, body.newKdfIterations]);
      newVersion = updated.rows[0]?.token_version ?? newVersion;
      const updatedBackup = await client.query("UPDATE identity_backups SET alg = $2, fingerprint = $3, blob = $4, version = $5, updated_at = now() WHERE user_id = $1", [userId, body.newBackup.alg, body.newBackup.fingerprint, body.newBackup.blob, body.newBackup.version]);
      if (updatedBackup.rowCount !== 1) throw new Error("Identity backup row is missing");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const accessToken = await createSessionToken(userId, config.JWT_SECRET, newVersion);
    response.json({ accessToken, kdfIterations: body.newKdfIterations });
  });

  router.get("/me", async (request, response) => {
    const result = await pool.query<{
      id: string;
      email: string;
      display_name: string;
      auth_provider: "password" | "google";
      fingerprint: string | null;
      key_alg: "X25519" | "P-256" | null;
      kdf_salt: Buffer | null;
      kdf_iterations: number;
      public_key: Buffer | null;
      created_at: Date;
    }>(
      "SELECT id, email, display_name, auth_provider, fingerprint, key_alg, kdf_salt, kdf_iterations, public_key, created_at FROM users WHERE id = $1",
      [authenticatedUserId(response)],
    );
    const user = result.rows[0];
    if (!user) {
      errorResponse(
        response,
        401,
        "UNAUTHORIZED",
        "Invalid or expired session",
      );
      return;
    }
    const vault = user.fingerprint !== null && user.key_alg !== null;
    response.json({
      vault,
      ...(user.kdf_salt ? { kdfSalt: user.kdf_salt.toString("base64url"), kdfIterations: user.kdf_iterations } : {}),
      ...(user.auth_provider === "google" && user.public_key ? { publicKey: user.public_key.toString("base64") } : {}),
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        authProvider: user.auth_provider,
        fingerprint: user.fingerprint,
        keyAlg: user.key_alg,
        createdAt: user.created_at.toISOString(),
      },
    });
  });

  router.patch("/me", profileUpdateIpLimiter, perUserLimit(10, 60 * 60_000, "Too many profile updates. Try again later."), async (request, response) => {
    const body = validatedBody(updateDisplayNameSchema, request, response);
    if (!body) return;
    const result = await pool.query<{
      id: string; email: string; display_name: string; auth_provider: "password" | "google";
      fingerprint: string | null; key_alg: "X25519" | "P-256" | null; created_at: Date;
    }>(
      `UPDATE users SET display_name = $2 WHERE id = $1
       RETURNING id, email, display_name, auth_provider, fingerprint, key_alg, created_at`,
      [authenticatedUserId(response), body.displayName],
    );
    const updated = result.rows[0];
    if (!updated) { errorResponse(response, 401, "UNAUTHORIZED", "Invalid or expired session"); return; }
    workspaceHub?.displayNameChanged(updated.id, updated.display_name);
    response.json({ user: {
      id: updated.id, email: updated.email, displayName: updated.display_name,
      authProvider: updated.auth_provider, fingerprint: updated.fingerprint,
      keyAlg: updated.key_alg, createdAt: updated.created_at.toISOString(),
    } });
  });

  router.post("/workspaces", async (request, response) => {
    const body = validatedBody(createWorkspaceBodySchema, request, response);
    if (!body) return;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO workspaces (id, name_sealed, owner_id) VALUES ($1, $2, $3)`,
        [body.id, body.nameSealed, authenticatedUserId(response)],
      );
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [body.id, authenticatedUserId(response)],
      );
      await client.query(
        `INSERT INTO workspace_keys (workspace_id, user_id, key_version, wrapped_key, wrapper_user_id)
         VALUES ($1, $2, 1, $3, $2)`,
        [body.id, authenticatedUserId(response), body.wrappedKey],
      );
      await client.query("COMMIT");
      response
        .status(201)
        .json({ id: body.id, role: "owner", currentKeyVersion: 1 });
    } catch (error) {
      await client.query("ROLLBACK");
      if (uniqueViolation(error) === "workspaces_pkey") {
        errorResponse(
          response,
          409,
          "WORKSPACE_EXISTS",
          "A workspace with this ID already exists",
        );
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/workspaces", async (request, response) => {
    const result = await pool.query(
      `SELECT w.id, w.name_sealed, w.current_key_version, w.needs_rotation, m.role
       FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = $1 ORDER BY w.created_at DESC`,
      [authenticatedUserId(response)],
    );
    response.json({
      workspaces: result.rows.map((row) => ({
        id: row.id,
        nameSealed: row.name_sealed,
        currentKeyVersion: row.current_key_version,
        needsRotation: row.needs_rotation,
        role: row.role,
      })),
    });
  });

  router.get("/workspaces/:id", async (request, response) => {
    const parsedId = workspaceIdSchema.safeParse(request.params.id);
    if (!parsedId.success) {
      errorResponse(
        response,
        400,
        "INVALID_REQUEST",
        "Workspace ID is invalid",
      );
      return;
    }
    const workspaceResult = await pool.query<{
      id: string;
      name_sealed: string;
      current_key_version: number;
      needs_rotation: boolean;
      role: string;
      wrapped_key: string | null;
      wrapper_user_id: string | null;
    }>(
      `SELECT w.id, w.name_sealed, w.current_key_version, w.needs_rotation, m.role, k.wrapped_key, k.wrapper_user_id
       FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
       LEFT JOIN workspace_keys k ON k.workspace_id = w.id AND k.user_id = m.user_id AND k.key_version = w.current_key_version
       WHERE w.id = $1`,
      [parsedId.data, authenticatedUserId(response)],
    );
    const workspace = workspaceResult.rows[0];
    if (!workspace) {
      errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
      return;
    }
    if (!workspace.wrapped_key || !workspace.wrapper_user_id) {
      errorResponse(
        response,
        409,
        "KEY_UNAVAILABLE",
        "Workspace key is unavailable for this member",
      );
      return;
    }
    const membersResult = await pool.query<{
      id: string;
      display_name: string;
      role: string;
      fingerprint: string;
      public_key: Buffer;
      key_alg: "X25519" | "P-256";
    }>(
      `SELECT u.id, u.display_name, m.role, u.fingerprint, u.public_key, u.key_alg
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1 ORDER BY m.joined_at, u.display_name`,
      [parsedId.data],
    );
    response.json({
      workspace: {
        id: workspace.id,
        nameSealed: workspace.name_sealed,
        currentKeyVersion: workspace.current_key_version,
        needsRotation: workspace.needs_rotation,
        role: workspace.role,
        wrappedKey: workspace.wrapped_key,
        wrapperUserId: workspace.wrapper_user_id,
      },
      members: membersResult.rows.map((member) => ({
        userId: member.id,
        displayName: member.display_name,
        role: member.role,
        fingerprint: member.fingerprint,
        publicKey: member.public_key.toString("base64"),
        keyAlg: member.key_alg,
      })),
    });
  });

  router.get("/workspaces/:id/keys", async (request, response) => {
    const workspaceId = workspaceIdSchema.safeParse(request.params.id);
    if (!workspaceId.success) {
      errorResponse(response, 400, "INVALID_REQUEST", "Workspace ID is invalid");
      return;
    }
    const userId = authenticatedUserId(response);
    const result = await pool.query<{
      current_key_version: number;
      name_sealed: string;
      key_version: number;
      wrapped_key: string;
      wrapper_user_id: string;
      wrapper_public_key: Buffer;
      wrapper_fingerprint: string;
      wrapper_key_alg: "X25519" | "P-256";
    }>(
      `SELECT w.current_key_version, w.name_sealed, k.key_version, k.wrapped_key,
              k.wrapper_user_id, u.public_key AS wrapper_public_key,
              u.fingerprint AS wrapper_fingerprint, u.key_alg AS wrapper_key_alg
       FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
       JOIN workspace_keys k ON k.workspace_id = w.id AND k.user_id = $2
       JOIN users u ON u.id = k.wrapper_user_id
       WHERE w.id = $1 ORDER BY k.key_version`,
      [workspaceId.data, userId],
    );
    if (result.rowCount === 0) {
      const member = await pool.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId.data, userId],
      );
      if (!member.rowCount) {
        errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
        return;
      }
      errorResponse(response, 409, "KEY_UNAVAILABLE", "Workspace keys are unavailable");
      return;
    }
    const first = result.rows[0];
    if (!first) {
      errorResponse(response, 409, "KEY_UNAVAILABLE", "Workspace keys are unavailable");
      return;
    }
    response.json({
      workspaceId: workspaceId.data,
      currentKeyVersion: first.current_key_version,
      nameSealed: first.name_sealed,
      keys: result.rows.map((row) => ({
        keyVersion: row.key_version,
        wrappedKey: row.wrapped_key,
        wrapperUserId: row.wrapper_user_id,
        wrapperPublicKey: row.wrapper_public_key.toString("base64"),
        wrapperFingerprint: row.wrapper_fingerprint,
        wrapperKeyAlg: row.wrapper_key_alg,
      })),
    });
  });

  router.post("/workspaces/:id/rotate", async (request, response) => {
    const workspaceId = workspaceIdSchema.safeParse(request.params.id);
    const body = validatedBody(rotateWorkspaceBodySchema, request, response);
    if (!workspaceId.success) {
      errorResponse(response, 400, "INVALID_REQUEST", "Workspace ID is invalid");
      return;
    }
    if (!body) return;
    const outcome = await rotateWorkspace(
      workspaceId.data,
      authenticatedUserId(response),
      body,
      body.removeUserId,
    );
    sendRotationOutcome(response, outcome, workspaceId.data, body.removeUserId);
  });

  router.post("/workspaces/:id/invites", async (request, response) => {
    const parsedId = workspaceIdSchema.safeParse(request.params.id);
    const body = validatedBody(createInviteBodySchema, request, response);
    if (!parsedId.success) {
      errorResponse(
        response,
        400,
        "INVALID_REQUEST",
        "Workspace ID is invalid",
      );
      return;
    }
    if (!body) return;
    const userId = authenticatedUserId(response);
    const expiresAt = new Date(
      Date.now() +
        { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 }[
          body.expiresIn
        ],
    );
    const inviteClient = await pool.connect();
    try {
      await inviteClient.query("BEGIN");
      const locked = await inviteClient.query<{ role: string; current_key_version: number }>(
        `SELECT m.role, w.current_key_version FROM workspaces w
         LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
         WHERE w.id = $1 FOR UPDATE OF w`,
        [parsedId.data, userId],
      );
      const record = locked.rows[0];
      if (!record) {
        await inviteClient.query("ROLLBACK");
        errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
        return;
      }
      if (record.role !== "owner") {
        await inviteClient.query("ROLLBACK");
        errorResponse(response, record.role ? 403 : 404, record.role ? "FORBIDDEN" : "NOT_FOUND", record.role ? "Only the workspace owner can create invites" : "Workspace not found");
        return;
      }
      if (record.current_key_version !== body.keyVersion) {
        await inviteClient.query("ROLLBACK");
        errorResponse(response, 409, "KEY_VERSION_MISMATCH", "Invite key version is no longer current");
        return;
      }
      await inviteClient.query(
        `INSERT INTO invites (id, workspace_id, created_by, role, wrapped_key, key_version, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [body.inviteId, parsedId.data, userId, body.role, body.wrappedKey, body.keyVersion, expiresAt],
      );
      await inviteClient.query("COMMIT");
    } catch (error) {
      await inviteClient.query("ROLLBACK");
      throw error;
    } finally {
      inviteClient.release();
    }
    response.status(201).json({
      invite: {
        inviteId: body.inviteId,
        workspaceId: parsedId.data,
        role: body.role,
        keyVersion: body.keyVersion,
        expiresAt: expiresAt.toISOString(),
        wrappedKey: body.wrappedKey,
      },
    });
  });

  router.get("/workspaces/:id/invites", async (request, response) => {
    const parsedId = workspaceIdSchema.safeParse(request.params.id);
    if (!parsedId.success) {
      errorResponse(
        response,
        400,
        "INVALID_REQUEST",
        "Workspace ID is invalid",
      );
      return;
    }
    const userId = authenticatedUserId(response);
    const membership = await pool.query<{ role: string }>(
      "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [parsedId.data, userId],
    );
    if (!membership.rows[0]) {
      errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
      return;
    }
    if (membership.rows[0].role !== "owner") {
      errorResponse(
        response,
        403,
        "FORBIDDEN",
        "Only the workspace owner can list invites",
      );
      return;
    }
    const invites = await pool.query<{
      id: string;
      role: "editor" | "viewer";
      wrapped_key: string;
      key_version: number;
      expires_at: Date;
      created_at: Date;
    }>(
      `SELECT id, role, wrapped_key, key_version, expires_at, created_at
       FROM invites
       WHERE workspace_id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC`,
      [parsedId.data],
    );
    response.json({
      invites: invites.rows.map((invite) => ({
        inviteId: invite.id,
        role: invite.role,
        wrappedKey: invite.wrapped_key,
        keyVersion: invite.key_version,
        expiresAt: invite.expires_at.toISOString(),
        createdAt: invite.created_at.toISOString(),
      })),
    });
  });

  router.delete(
    "/workspaces/:id/invites/:inviteId",
    async (request, response) => {
      const workspaceId = workspaceIdSchema.safeParse(request.params.id);
      const inviteId = workspaceIdSchema.safeParse(request.params.inviteId);
      if (!workspaceId.success || !inviteId.success) {
        errorResponse(
          response,
          400,
          "INVALID_REQUEST",
          "Workspace or invite ID is invalid",
        );
        return;
      }
      const userId = authenticatedUserId(response);
      const membership = await pool.query<{ role: string }>(
        "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId.data, userId],
      );
      if (!membership.rows[0]) {
        errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
        return;
      }
      if (membership.rows[0].role !== "owner") {
        errorResponse(
          response,
          403,
          "FORBIDDEN",
          "Only the workspace owner can revoke invites",
        );
        return;
      }
      const revoked = await pool.query(
        `UPDATE invites SET revoked_at = now()
       WHERE id = $1 AND workspace_id = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id`,
        [inviteId.data, workspaceId.data],
      );
      if (!revoked.rowCount) {
        errorResponse(response, 404, "NOT_FOUND", "Pending invite not found");
        return;
      }
      response.json({ revoked: true });
    },
  );

  router.get("/invites/:inviteId", async (request, response) => {
    const inviteId = workspaceIdSchema.safeParse(request.params.inviteId);
    if (!inviteId.success) {
      errorResponse(response, 400, "INVALID_REQUEST", "Invite ID is invalid");
      return;
    }
    const invite = await pool.query<{
      workspace_id: string;
      role: "editor" | "viewer";
      wrapped_key: string;
      key_version: number;
      expires_at: Date;
      name_sealed: string;
    }>(
      `SELECT i.workspace_id, i.role, i.wrapped_key, i.key_version, i.expires_at, w.name_sealed
       FROM invites i JOIN workspaces w ON w.id = i.workspace_id
       WHERE i.id = $1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`,
      [inviteId.data],
    );
    const record = invite.rows[0];
    if (!record) {
      errorResponse(response, 404, "NOT_FOUND", "Invite is invalid or expired");
      return;
    }
    response.json({
      invite: {
        inviteId: inviteId.data,
        workspaceId: record.workspace_id,
        role: record.role,
        wrappedKey: record.wrapped_key,
        keyVersion: record.key_version,
        expiresAt: record.expires_at.toISOString(),
        nameSealed: record.name_sealed,
      },
    });
  });

  router.post("/invites/:inviteId/accept", requireVault, async (request, response) => {
    const inviteId = workspaceIdSchema.safeParse(request.params.inviteId);
    const body = validatedBody(acceptInviteBodySchema, request, response);
    if (!inviteId.success) {
      errorResponse(response, 400, "INVALID_REQUEST", "Invite ID is invalid");
      return;
    }
    if (!body) return;
    const userId = authenticatedUserId(response);
    const client = await pool.connect();
    let workspaceId = "";
    let acceptedRole: "editor" | "viewer" = "viewer";
    try {
      await client.query("BEGIN");
      const inviteWorkspace = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM invites WHERE id = $1",
        [inviteId.data],
      );
      if (!inviteWorkspace.rows[0]) {
        await client.query("ROLLBACK");
        errorResponse(response, 404, "NOT_FOUND", "Invite is invalid or expired");
        return;
      }
      const lockedWorkspace = await client.query<{ current_key_version: number }>(
        "SELECT current_key_version FROM workspaces WHERE id = $1 FOR UPDATE",
        [inviteWorkspace.rows[0].workspace_id],
      );
      const currentVersion = lockedWorkspace.rows[0]?.current_key_version;
      const lockedInvite = await client.query<{
        workspace_id: string;
        role: "editor" | "viewer";
        key_version: number;
        expired: boolean;
        used_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT workspace_id, role, key_version, expires_at <= now() AS expired, used_at, revoked_at
         FROM invites WHERE id = $1 FOR UPDATE`,
        [inviteId.data],
      );
      const invite = lockedInvite.rows[0];
      if (!invite || invite.expired || invite.used_at || invite.revoked_at) {
        await client.query("ROLLBACK");
        errorResponse(
          response,
          404,
          "NOT_FOUND",
          "Invite is invalid or expired",
        );
        return;
      }
      workspaceId = invite.workspace_id;
      if (invite.key_version !== currentVersion) {
        await client.query("ROLLBACK");
        errorResponse(response, 409, "STALE_INVITE_VERSION", "This invite uses an outdated workspace key");
        return;
      }
      acceptedRole = invite.role;
      const existingMember = await client.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId, userId],
      );
      if (existingMember.rowCount) {
        await client.query("ROLLBACK");
        errorResponse(
          response,
          409,
          "ALREADY_A_MEMBER",
          "You are already a workspace member",
        );
        return;
      }
      await client.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)",
        [workspaceId, userId, invite.role],
      );
      await client.query(
        `INSERT INTO workspace_keys (workspace_id, user_id, key_version, wrapped_key, wrapper_user_id)
         VALUES ($1, $2, $3, $4, $2)`,
        [workspaceId, userId, invite.key_version, body.wrappedForSelf],
      );
      await client.query(
        "UPDATE invites SET used_by = $2, used_at = now() WHERE id = $1",
        [inviteId.data, userId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (uniqueViolation(error) === "workspace_members_pkey") {
        errorResponse(
          response,
          409,
          "ALREADY_A_MEMBER",
          "You are already a workspace member",
        );
        return;
      }
      throw error;
    } finally {
      client.release();
    }
    const memberResult = await pool.query<{
      user_id: string;
      display_name: string;
      role: "owner" | "editor" | "viewer";
      fingerprint: string;
      public_key: Buffer;
    }>(
      `SELECT u.id AS user_id, u.display_name, m.role, u.fingerprint, u.public_key
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1 AND m.user_id = $2`,
      [workspaceId, userId],
    );
    const memberRecord = memberResult.rows[0];
    if (memberRecord) {
      const member: WorkspaceMemberDirectory = {
        userId: memberRecord.user_id,
        displayName: memberRecord.display_name,
        role: memberRecord.role,
        fingerprint: memberRecord.fingerprint,
        publicKey: memberRecord.public_key.toString("base64"),
      };
      workspaceHub?.memberAdded(workspaceId, member);
    }
    response.status(200).json({ workspaceId, role: acceptedRole });
  });

  router.patch("/workspaces/:id/members/:userId", async (request, response) => {
    const workspaceId = workspaceIdSchema.safeParse(request.params.id);
    const targetUserId = workspaceIdSchema.safeParse(request.params.userId);
    const body = validatedBody(updateMemberRoleBodySchema, request, response);
    if (!workspaceId.success || !targetUserId.success) {
      errorResponse(
        response,
        400,
        "INVALID_REQUEST",
        "Workspace or user ID is invalid",
      );
      return;
    }
    if (!body) return;
    const userId = authenticatedUserId(response);
    const owner = await pool.query<{ role: string }>(
      "SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId.data, userId],
    );
    if (!owner.rows[0]) {
      errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
      return;
    }
    if (owner.rows[0].role !== "owner") {
      errorResponse(
        response,
        403,
        "FORBIDDEN",
        "Only the workspace owner can change roles",
      );
      return;
    }
    const changed = await pool.query<{ role: string }>(
      `UPDATE workspace_members SET role = $3
       WHERE workspace_id = $1 AND user_id = $2 AND role <> 'owner'
       RETURNING role`,
      [workspaceId.data, targetUserId.data, body.role],
    );
    if (!changed.rowCount) {
      const target = await pool.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId.data, targetUserId.data],
      );
      if (target.rowCount) {
        errorResponse(
          response,
          409,
          "OWNER_ROLE_IMMUTABLE",
          "The owner role cannot be changed",
        );
      } else {
        errorResponse(response, 404, "NOT_FOUND", "Workspace member not found");
      }
      return;
    }
    workspaceHub?.roleChanged(workspaceId.data, targetUserId.data, body.role);
    response.json({ userId: targetUserId.data, role: body.role });
  });

  router.delete(
    "/workspaces/:id/members/:userId",
    async (request, response) => {
      const workspaceId = workspaceIdSchema.safeParse(request.params.id);
      const targetUserId = workspaceIdSchema.safeParse(request.params.userId);
      if (!workspaceId.success || !targetUserId.success) {
        errorResponse(
          response,
          400,
          "INVALID_REQUEST",
          "Workspace or user ID is invalid",
        );
        return;
      }
      const body = validatedBody(removeMemberWithRotationBodySchema, request, response);
      if (!body) return;
      const outcome = await rotateWorkspace(
        workspaceId.data,
        authenticatedUserId(response),
        body,
        targetUserId.data,
      );
      sendRotationOutcome(response, outcome, workspaceId.data, targetUserId.data);
    },
  );

  router.post("/workspaces/:id/leave", async (request, response) => {
    const workspaceId = workspaceIdSchema.safeParse(request.params.id);
    if (!workspaceId.success) {
      errorResponse(response, 400, "INVALID_REQUEST", "Workspace ID is invalid");
      return;
    }
    const userId = authenticatedUserId(response);
    const client = await pool.connect();
    let ownerId: string | null = null;
    try {
      await client.query("BEGIN");
      const locked = await client.query<{ owner_id: string; role: string | null }>(
        `SELECT w.owner_id, m.role FROM workspaces w
         LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
         WHERE w.id = $1 FOR UPDATE OF w`,
        [workspaceId.data, userId],
      );
      const record = locked.rows[0];
      if (!record || !record.role) {
        await client.query("ROLLBACK");
        errorResponse(response, 404, "NOT_FOUND", "Workspace not found");
        return;
      }
      if (record.role === "owner") {
        await client.query("ROLLBACK");
        errorResponse(response, 403, "OWNER_CANNOT_LEAVE", "The owner cannot leave the workspace");
        return;
      }
      ownerId = record.owner_id;
      await client.query("DELETE FROM workspace_keys WHERE workspace_id = $1 AND user_id = $2", [workspaceId.data, userId]);
      await client.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [workspaceId.data, userId]);
      await client.query("UPDATE workspaces SET needs_rotation = true WHERE id = $1", [workspaceId.data]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    workspaceHub?.removeMember(workspaceId.data, userId);
    if (ownerId) workspaceHub?.rotationNeeded(workspaceId.data, ownerId);
    response.json({ left: true, needsRotation: true });
  });

  router.use((_request, response) => {
    errorResponse(response, 404, "NOT_FOUND", "API route not found");
  });
  router.use(failureHandler);
  return router;
}
