import express from "express";
import dotenv from "dotenv";
import { Pool } from "pg";
import request from "supertest";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import {
  createRecoverableIdentity,
  deriveAccountKeys,
  parseServerMessage,
  type IdentityKeyPair,
  type ServerSignalMessage,
} from "@zerocloud/shared";
import { createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiRouter, type ApiConfig } from "../api.js";
import { googleCodeChallenge, verifyGoogleFlowCookie } from "../auth/googleOAuth.js";
import { migrateDatabase } from "../db/migrate.js";
import { WorkspaceHub } from "../workspaceHub.js";

dotenv.config({ path: "../../.env" });
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const jwtSecret =
  process.env.JWT_SECRET ?? "test-secret-must-be-at-least-32-characters";
const testConfig = {
  JWT_SECRET: jwtSecret,
};

if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to the isolated zerocloud_test database before running API tests",
  );
}
if (new URL(testDatabaseUrl).pathname.replace(/^\//, "") !== "zerocloud_test") {
  throw new Error(
    "API tests refuse to run unless TEST_DATABASE_URL points to zerocloud_test",
  );
}

const pool = new Pool({ connectionString: testDatabaseUrl });

function apiClient(config: ApiConfig = testConfig) {
  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use("/api", createApiRouter(pool, config));
  return request(app);
}

let googleSigningKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let googleWrongSigningKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let googleJwks: JWTVerifyGetKey;

async function signGoogleIdToken(input: {
  nonce: string;
  sub?: string;
  email?: string;
  emailVerified?: boolean;
  audience?: string;
  issuer?: string;
  expired?: boolean;
  kid?: string;
  wrongKey?: boolean;
}): Promise<string> {
  const payload = {
    sub: input.sub ?? "google-subject-123",
    email: input.email ?? "google@example.test",
    email_verified: input.emailVerified ?? true,
    name: "Google Person",
    nonce: input.nonce,
  };
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: input.kid ?? "google-test-key" })
    .setIssuer(input.issuer ?? "https://accounts.google.com")
    .setAudience(input.audience ?? "google-test-client")
    .setIssuedAt(now)
    .setExpirationTime(input.expired ? now - 1 : now + 300)
    .sign(input.wrongKey ? googleWrongSigningKey : googleSigningKey);
}

function googleApiClient(idTokenSource: string | (() => string)) {
  const config: ApiConfig = {
    ...testConfig,
    GOOGLE_AUTH_ENABLED: true,
    GOOGLE_CLIENT_ID: "google-test-client",
    GOOGLE_CLIENT_SECRET: "google-test-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:4000/api/auth/google/callback",
    WEB_ORIGIN: "http://localhost:3000",
    GOOGLE_JWKS: googleJwks,
    GOOGLE_FETCH: async (_input, init) => {
      const form = new URLSearchParams(String(init?.body ?? ""));
      if (!form.get("code_verifier")) return new Response("missing PKCE verifier", { status: 400 });
      const idToken = typeof idTokenSource === "string" ? idTokenSource : idTokenSource();
      return Response.json({ access_token: "google-access-token-never-stored", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
    },
  };
  return apiClient(config);
}

function createGoogleTestClient() {
  let idToken = "";
  return {
    client: googleApiClient(() => idToken),
    setToken(token: string) { idToken = token; },
  };
}

async function startGoogleFlow(client: ReturnType<typeof apiClient>, query: Record<string, string> = {}) {
  const start = await client.get("/api/auth/google/start").query(query);
  const setCookieHeader = start.headers["set-cookie"];
  const setCookie = (Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader) ?? "";
  const cookiePair = setCookie.split(";", 1)[0] ?? "";
  const encodedCookie = decodeURIComponent(cookiePair.slice(cookiePair.indexOf("=") + 1));
  const flow = verifyGoogleFlowCookie(encodedCookie, jwtSecret);
  if (!flow) throw new Error("OAuth flow cookie was not valid");
  return { start, cookiePair, flow };
}

async function issueGoogleTicket(
  flowOptions: { returnTo?: string; channel?: string } = {},
  tokenOptions: Omit<Parameters<typeof signGoogleIdToken>[0], "nonce"> & { nonce?: string } = {},
) {
  const { client, setToken } = createGoogleTestClient();
  const { cookiePair, flow } = await startGoogleFlow(client, flowOptions);
  const token = await signGoogleIdToken({ ...tokenOptions, nonce: tokenOptions.nonce ?? flow.nonce });
  setToken(token);
  const callback = await client.get("/api/auth/google/callback")
    .set("cookie", cookiePair)
    .query({ code: "authorization-code-must-not-be-logged", state: flow.state });
  const fragment = new URLSearchParams(new URL(callback.headers.location as string).hash.slice(1));
  return { client, flow, callback, ticket: fragment.get("ticket"), fragment };
}

function nextSocketMessage(
  socket: WebSocket,
  expectedType?: ServerSignalMessage["type"],
): Promise<ServerSignalMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Timed out waiting for WebSocket message")),
      3000,
    );
    const onMessage = (raw: RawData): void => {
      const parsed = parseServerMessage(raw.toString());
      if (parsed.success && expectedType && parsed.data.type !== expectedType)
        return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      if (!parsed.success) reject(new Error(parsed.error));
      else resolve(parsed.data);
    };
    socket.on("message", onMessage);
  });
}

async function openAuthenticatedSocket(
  server: WebSocketServer,
  token: string,
): Promise<WebSocket> {
  const address = server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const authenticated = nextSocketMessage(socket);
  socket.send(JSON.stringify({ type: "auth", token }));
  await authenticated;
  return socket;
}

async function identityPair(email = "person@example.com", password = "correct-horse-battery", forceP256 = false): Promise<{
  pair: IdentityKeyPair;
  fingerprint: string;
  backup: Awaited<ReturnType<typeof createRecoverableIdentity>>["backup"];
}> {
  const keys = await deriveAccountKeys(password, email, 100_000);
  const pair = await createRecoverableIdentity(keys.backupKey, forceP256);
  return { pair, fingerprint: pair.fingerprint, backup: pair.backup };
}

async function register(
  client: ReturnType<typeof apiClient>,
  email: string,
  identityInput?: Awaited<ReturnType<typeof identityPair>>,
  password = "correct-horse-battery",
) {
  const identity = identityInput ?? (await identityPair(email, password));
  return client.post("/api/auth/register").send({
    email,
    authSecret: (await deriveAccountKeys(password, email, 100_000)).authSecret,
    kdfIterations: 100_000,
    displayName: "Test User",
    publicKey: Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
    keyAlg: identity.pair.algorithm,
    fingerprint: identity.fingerprint,
    backup: identity.backup,
  });
}

async function loginSecret(email: string, password: string, iterations = 100_000) {
  return (await deriveAccountKeys(password, email, iterations)).authSecret;
}

beforeAll(async () => {
  const keys = await generateKeyPair("RS256");
  googleSigningKey = keys.privateKey;
  const wrongKeys = await generateKeyPair("RS256");
  googleWrongSigningKey = wrongKeys.privateKey;
  const jwk = await exportJWK(keys.publicKey);
  jwk.kid = "google-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const localJwks = createLocalJWKSet({ keys: [jwk] });
  googleJwks = localJwks as JWTVerifyGetKey;
  await migrateDatabase(pool);
});
beforeEach(async () => {
  await pool.query(
    "TRUNCATE oauth_tickets, invites, workspace_keys, workspace_members, workspaces, users CASCADE",
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Google OAuth authorization code flow", () => {
  it("starts server-side PKCE and stores state, nonce, verifier, and popup channel in the signed cookie", async () => {
    const { client } = createGoogleTestClient();
    const channel = "zcg_AAAAAAAAAAAAAAAAAAAAAA";
    const { start, flow } = await startGoogleFlow(client, { returnTo: "//evil.example", channel });
    expect(start.status).toBe(302);
    expect(start.headers.location).toContain("https://accounts.google.com/o/oauth2/v2/auth?");
    const authorization = new URL(start.headers.location as string);
    expect(authorization.searchParams.get("code_challenge")).toBe(googleCodeChallenge(flow.codeVerifier));
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("scope")).toBe("openid email profile");
    expect(authorization.searchParams.get("state")).toBe(flow.state);
    expect(flow.returnTo).toBe("/workspaces");
    expect(flow.channelName).toBe(channel);
    const cookieHeader = start.headers["set-cookie"];
    const cookie = (Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader) ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/api/auth/google");
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).not.toContain("Secure");
  });

  it("rejects missing cookies and mismatched state and clears the flow cookie", async () => {
    const { client } = createGoogleTestClient();
    const { cookiePair, flow } = await startGoogleFlow(client);
    const mismatch = await client.get("/api/auth/google/callback")
      .set("cookie", cookiePair).query({ code: "ignored-code", state: "wrong-state" });
    expect(new URL(mismatch.headers.location as string).hash).toContain("google_sign_in_failed");
    const clearedCookie = mismatch.headers["set-cookie"];
    expect((Array.isArray(clearedCookie) ? clearedCookie[0] : clearedCookie) ?? "").toContain("Max-Age=0");
    const missing = await client.get("/api/auth/google/callback").query({ code: "ignored-code", state: flow.state });
    expect(new URL(missing.headers.location as string).hash).toContain("google_sign_in_failed");
  });

  it("rejects Google's OAuth error callback and clears the flow cookie", async () => {
    const { client } = createGoogleTestClient();
    const { cookiePair } = await startGoogleFlow(client);
    const callback = await client.get("/api/auth/google/callback").set("cookie", cookiePair).query({ error: "access_denied" });
    expect(new URL(callback.headers.location as string).hash).toContain("google_sign_in_cancelled");
    const clearCookie = callback.headers["set-cookie"];
    expect((Array.isArray(clearCookie) ? clearCookie[0] : clearCookie) ?? "").toContain("Max-Age=0");
  });

  it.each([
    ["wrong audience", { audience: "other-client" }],
    ["wrong issuer", { issuer: "https://accounts.google.com.evil.test" }],
    ["expired token", { expired: true }],
    ["wrong nonce", { nonce: "wrong-nonce" }],
    ["unverified email", { emailVerified: false }],
    ["invalid signature", { wrongKey: true }],
    ["unknown key ID", { kid: "unknown-google-key" }],
  ] as const)("rejects an ID token with %s", async (_label, options) => {
    const result = await issueGoogleTicket({}, options);
    expect(result.callback.status).toBe(302);
    expect(new URL(result.callback.headers.location as string).hash).toContain("google_sign_in_failed");
    const count = await pool.query("SELECT count(*)::int AS count FROM oauth_tickets");
    expect(count.rows[0]?.count).toBe(0);
  });

  it("creates a no-vault account and exchanges a ticket once without exposing tokens in redirects", async () => {
    const result = await issueGoogleTicket({ returnTo: "/" });
    expect(result.callback.status).toBe(302);
    const redirect = new URL(result.callback.headers.location as string);
    expect(redirect.origin).toBe("http://localhost:3000");
    expect(redirect.pathname).toBe("/auth/google");
    expect(redirect.search).toBe("");
    expect(result.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(redirect.hash).toContain(`ticket=${result.ticket}`);
    expect(redirect.href).not.toContain("authorization-code-must-not-be-logged");
    expect(redirect.href).not.toContain("google-access-token-never-stored");
    expect(redirect.href).not.toContain("id_token");
    expect(redirect.href).not.toContain("access_token");

    const exchanged = await result.client.post("/api/auth/google/exchange").send({ ticket: result.ticket });
    expect(exchanged.status, JSON.stringify({ ticket: result.ticket, fragment: result.fragment.toString(), error: exchanged.body })).toBe(200);
    expect(exchanged.body.vault).toBe(false);
    expect(exchanged.body.returnTo).toBe("/");
    expect(exchanged.body.user.fingerprint).toBeNull();
    expect(exchanged.body.user.keyAlg).toBeNull();
    expect(exchanged.body.user.authProvider).toBe("google");
    expect(decodeJwt(exchanged.body.accessToken)).not.toHaveProperty("vault");
    const stored = await pool.query<{ auth_provider: string; google_sub: string; password_hash: string | null; fingerprint: string | null }>(
      "SELECT auth_provider, google_sub, password_hash, fingerprint FROM users WHERE id = $1",
      [exchanged.body.user.id],
    );
    expect(stored.rows[0]).toMatchObject({ auth_provider: "google", google_sub: "google-subject-123", password_hash: null, fingerprint: null });
    const me = await result.client.get("/api/me").set("authorization", `Bearer ${exchanged.body.accessToken}`);
    expect(me.body.vault).toBe(false);
    expect(me.body.user.authProvider).toBe("google");
    expect((await result.client.post("/api/auth/google/exchange").send({ ticket: result.ticket })).status).toBe(400);
  });

  it("sets up a Google vault atomically with a ciphertext-only identity backup", async () => {
    const oauth = await issueGoogleTicket();
    const exchange = await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket });
    expect(exchange.status).toBe(200);
    const backupKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const identity = await createRecoverableIdentity(backupKey, true);
    const body = {
      vaultAuthSecret: Buffer.alloc(32, 9).toString("base64url").slice(0, 43),
      publicKey: Buffer.from(identity.publicKeyRaw).toString("base64"),
      keyAlg: identity.algorithm,
      fingerprint: identity.fingerprint,
      kdfSalt: Buffer.alloc(16, 7).toString("base64url"),
      kdfIterations: 100_000,
      backup: identity.backup,
    };
    const setup = await oauth.client.post("/api/auth/google/vault")
      .set("authorization", `Bearer ${exchange.body.accessToken}`).send(body);
    expect(setup.status).toBe(201);
    expect(setup.body).toMatchObject({ vault: true, user: { authProvider: "google", fingerprint: identity.fingerprint, keyAlg: identity.algorithm } });
    expect(setup.body.kdfSalt).toBe(body.kdfSalt);
    const userRow = (await pool.query("SELECT fingerprint, kdf_salt, password_hash, vault_password_hash FROM users WHERE id = $1", [exchange.body.user.id])).rows[0];
    expect(userRow).toMatchObject({ fingerprint: identity.fingerprint, password_hash: null });
    expect(userRow.vault_password_hash).toEqual(expect.any(String));
    const stored = await pool.query("SELECT alg, fingerprint, blob, version FROM identity_backups WHERE user_id = $1", [exchange.body.user.id]);
    expect(stored.rows).toEqual([body.backup]);
    expect((await oauth.client.get("/api/me").set("authorization", `Bearer ${exchange.body.accessToken}`)).body)
      .toMatchObject({ vault: true, kdfSalt: body.kdfSalt, kdfIterations: 100_000, publicKey: body.publicKey });
    expect((await oauth.client.post("/api/auth/google/vault").set("authorization", `Bearer ${exchange.body.accessToken}`).send(body)).status).toBe(409);
    expect(body).not.toHaveProperty("password");
    expect(body).not.toHaveProperty("backupKey");
  });

  it("rolls back Google vault identity fields if storing the backup fails", async () => {
    const oauth = await issueGoogleTicket();
    const exchange = await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket });
    const backupKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const identity = await createRecoverableIdentity(backupKey, true);
    await pool.query("INSERT INTO identity_backups (user_id, alg, fingerprint, blob, version) VALUES ($1, $2, $3, $4, 1)", [exchange.body.user.id, identity.algorithm, identity.fingerprint, identity.backup.blob]);
    const body = { vaultAuthSecret: Buffer.alloc(32, 8).toString("base64url").slice(0, 43), publicKey: Buffer.from(identity.publicKeyRaw).toString("base64"), keyAlg: identity.algorithm, fingerprint: identity.fingerprint, kdfSalt: Buffer.alloc(16, 8).toString("base64url"), kdfIterations: 100_000, backup: identity.backup };
    const setup = await oauth.client.post("/api/auth/google/vault").set("authorization", `Bearer ${exchange.body.accessToken}`).send(body);
    expect(setup.status).toBe(500);
    expect((await pool.query("SELECT fingerprint, kdf_salt FROM users WHERE id = $1", [exchange.body.user.id])).rows[0]).toMatchObject({ fingerprint: null, kdf_salt: null });
  });

  it("rejects password login for Google accounts with the generic credential response", async () => {
    const result = await issueGoogleTicket();
    const exchanged = await result.client.post("/api/auth/google/exchange").send({ ticket: result.ticket });
    const googleLogin = await result.client.post("/api/auth/login").send({
      email: "google@example.test",
      authSecret: await loginSecret("google@example.test", "some-valid-but-unrelated-password"),
    });
    const unknownLogin = await result.client.post("/api/auth/login").send({
      email: "unknown@example.test",
      authSecret: await loginSecret("unknown@example.test", "some-valid-but-unrelated-password"),
    });
    expect(googleLogin.status).toBe(401);
    expect(googleLogin.body.error).toEqual(unknownLogin.body.error);
    expect((await result.client.post("/api/auth/prelogin").send({ email: "google@example.test" })).body)
      .toEqual((await result.client.post("/api/auth/prelogin").send({ email: "unknown@example.test" })).body);
    expect(exchanged.status).toBe(200);
    const registerCollision = await register(apiClient(), "google@example.test");
    expect(registerCollision.status).toBe(409);
    expect(registerCollision.body.error.code).toBe("EMAIL_EXISTS");
  });

  it("consumes a ticket for an email collision with a password account", async () => {
    const client = apiClient();
    expect((await register(client, "google@example.test")).status).toBe(201);
    const oauth = await issueGoogleTicket();
    const collision = await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket });
    expect(collision.status).toBe(409);
    expect(collision.body.error).toMatchObject({ code: "ACCOUNT_EXISTS", message: "An account with this email already exists. Sign in with your password." });
    expect((await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket })).status).toBe(400);
    const rows = await pool.query("SELECT auth_provider FROM users WHERE email = $1", ["google@example.test"]);
    expect(rows.rows).toEqual([{ auth_provider: "password" }]);
  });

  it("allows one of two concurrent exchanges of the same ticket", async () => {
    const oauth = await issueGoogleTicket();
    const responses = await Promise.all([
      oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket }),
      oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    const rows = await pool.query("SELECT count(*)::int AS count FROM users WHERE google_sub = $1", ["google-subject-123"]);
    expect(rows.rows[0]?.count).toBe(1);
  });

  it("rejects an expired ticket without creating an account", async () => {
    const oauth = await issueGoogleTicket();
    await pool.query("UPDATE oauth_tickets SET expires_at = now() - interval '1 second'");
    const response = await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_OAUTH_TICKET");
    const users = await pool.query("SELECT count(*)::int AS count FROM users");
    expect(users.rows[0]?.count).toBe(0);
  });

  it("creates one account for two concurrent first sign-ins with the same Google sub", async () => {
    const first = await issueGoogleTicket();
    const second = await issueGoogleTicket({ returnTo: "/settings/security" });
    const responses = await Promise.all([
      first.client.post("/api/auth/google/exchange").send({ ticket: first.ticket }),
      second.client.post("/api/auth/google/exchange").send({ ticket: second.ticket }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const rows = await pool.query("SELECT count(*)::int AS count FROM users WHERE google_sub = $1", ["google-subject-123"]);
    expect(rows.rows[0]?.count).toBe(1);
  });

  it("handles concurrent email collisions without partial or duplicate accounts", async () => {
    const makeTicket = (sub: string) => issueGoogleTicket({}, { sub, email: "shared@example.test" });
    const [first, second] = await Promise.all([makeTicket("google-sub-one"), makeTicket("google-sub-two")]);
    const responses = await Promise.all([
      first.client.post("/api/auth/google/exchange").send({ ticket: first.ticket }),
      second.client.post("/api/auth/google/exchange").send({ ticket: second.ticket }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const rows = await pool.query("SELECT count(*)::int AS count FROM users WHERE email = $1", ["shared@example.test"]);
    expect(rows.rows[0]?.count).toBe(1);
  });

  it("keeps the prior email and completes sign-in when a verified email now collides", async () => {
    const initial = await issueGoogleTicket();
    const firstSession = await initial.client.post("/api/auth/google/exchange").send({ ticket: initial.ticket });
    const passwordAccount = await apiClient();
    expect((await register(passwordAccount, "used@example.test")).status).toBe(201);
    const changedEmail = await issueGoogleTicket({}, { email: "used@example.test" });
    const returning = await changedEmail.client.post("/api/auth/google/exchange").send({ ticket: changedEmail.ticket });
    expect(returning.status, JSON.stringify(returning.body)).toBe(200);
    expect(returning.body.user.email).toBe("google@example.test");
    const row = await pool.query("SELECT email FROM users WHERE google_sub = $1", ["google-subject-123"]);
    expect(row.rows[0]?.email).toBe("google@example.test");
    expect(firstSession.status).toBe(200);
  });

  it("updates a returning Google account to an unused verified email", async () => {
    const initial = await issueGoogleTicket();
    const created = await initial.client.post("/api/auth/google/exchange").send({ ticket: initial.ticket });
    const changedEmail = await issueGoogleTicket({}, { email: "updated@example.test" });
    const returning = await changedEmail.client.post("/api/auth/google/exchange").send({ ticket: changedEmail.ticket });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(returning.status).toBe(200);
    expect(returning.body.user.email).toBe("updated@example.test");
  });

  it("blocks no-vault workspace access based on the database even if a JWT claims vault true", async () => {
    const oauth = await issueGoogleTicket();
    const exchanged = await oauth.client.post("/api/auth/google/exchange").send({ ticket: oauth.ticket });
    const token = await new SignJWT({ vault: true, tokenVersion: 0 })
      .setProtectedHeader({ alg: "HS256" }).setIssuer("zerocloud").setSubject(exchanged.body.user.id)
      .setIssuedAt().setExpirationTime("12h").sign(new TextEncoder().encode(jwtSecret));
    const create = await oauth.client.post("/api/workspaces").set("authorization", `Bearer ${token}`).send({});
    const list = await oauth.client.get("/api/workspaces").set("authorization", `Bearer ${token}`);
    const invite = await oauth.client.post(`/api/invites/${crypto.randomUUID()}/accept`).set("authorization", `Bearer ${token}`).send({});
    for (const response of [create, list, invite]) {
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("VAULT_REQUIRED");
    }

    const socketServer = new WebSocketServer({ port: 0 });
    const hub = new WorkspaceHub(pool, jwtSecret);
    socketServer.on("connection", (socket) => hub.accept(socket));
    const address = socketServer.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const rejected = nextSocketMessage(socket);
    socket.send(JSON.stringify({ type: "auth", token }));
    const message = await rejected;
    expect(message.type).toBe("error");
    if (message.type === "error") expect(message.code).toBe("VAULT_REQUIRED");
    socket.close();
    await new Promise<void>((resolve) => socketServer.close(() => resolve()));
  });

  it("limits Google flow routes to twenty requests per minute and IP", async () => {
    const { client } = createGoogleTestClient();
    for (let attempt = 0; attempt < 20; attempt += 1) expect((await client.get("/api/auth/google/start")).status).toBe(302);
    const limited = await client.get("/api/auth/google/start");
    expect(limited.status).toBe(429);
  });
});

describe("account API", () => {
  it("registers and logs in with a normalized email", async () => {
    const client = apiClient();
    const identity = await identityPair("Person@Example.com");
    const created = await register(client, "  Person@Example.com ", identity);
    expect(created.status).toBe(201);
    expect(created.body.user.email).toBe("person@example.com");
    expect(created.body.user.fingerprint).toBe(identity.fingerprint);
    expect(typeof created.body.accessToken).toBe("string");

    const login = await client.post("/api/auth/login").send({
      email: "PERSON@example.com",
      authSecret: await loginSecret("PERSON@example.com", "correct-horse-battery"),
    });
    expect(login.status).toBe(200);
    expect(login.body.user.fingerprint).toBe(identity.fingerprint);
  });

  it("rejects duplicate email and duplicate fingerprint distinctly", async () => {
    const client = apiClient();
    const firstIdentity = await identityPair();
    const secondIdentity = await identityPair();
    expect(
      (await register(client, "person@example.com", firstIdentity)).status,
    ).toBe(201);

    const duplicateEmail = await register(
      client,
      "PERSON@example.com",
      secondIdentity,
    );
    expect(duplicateEmail.status).toBe(409);
    expect(duplicateEmail.body.error.code).toBe("EMAIL_EXISTS");

    const duplicateIdentity = await register(
      client,
      "other@example.com",
      firstIdentity,
    );
    expect(duplicateIdentity.status).toBe(409);
    expect(duplicateIdentity.body.error.code).toBe("IDENTITY_CONFLICT");
  });

  it("rejects a fingerprint mismatch and a weak password", async () => {
    const client = apiClient();
    const identity = await identityPair("known@example.com");
    const mismatch = await client.post("/api/auth/register").send({
      email: "person@example.com",
      authSecret: await loginSecret("person@example.com", "correct-horse-battery"),
      kdfIterations: 100_000,
      displayName: "Test User",
      publicKey: Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
      keyAlg: identity.pair.algorithm,
      fingerprint: "0".repeat(64),
      backup: identity.backup,
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe("FINGERPRINT_MISMATCH");

    const weak = await client.post("/api/auth/register").send({
      email: "person@example.com",
      password: "too-short-raw-password",
      displayName: "Test User",
      publicKey: Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
      keyAlg: identity.pair.algorithm,
      fingerprint: identity.fingerprint,
    });
    expect(weak.status).toBe(400);
  });

  it("requires a valid encrypted backup and rejects a raw password field", async () => {
    const client = apiClient();
    const email = "no-backup@example.com";
    const identity = await identityPair(email);
    const secret = await loginSecret(email, "correct-horse-battery");
    const withoutBackup = await client.post("/api/auth/register").send({
      email, authSecret: secret, kdfIterations: 100_000, displayName: "Test User",
      publicKey: Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
      keyAlg: identity.pair.algorithm, fingerprint: identity.fingerprint,
    });
    expect(withoutBackup.status).toBe(400);
    const withRawPassword = await client.post("/api/auth/register").send({
      email, password: "correct-horse-battery", authSecret: secret, kdfIterations: 100_000,
      displayName: "Test User", publicKey: Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
      keyAlg: identity.pair.algorithm, fingerprint: identity.fingerprint, backup: identity.backup,
    });
    expect(withRawPassword.status).toBe(400);
  });

  it("uses the same invalid-credentials response for unknown email and wrong password", async () => {
    const client = apiClient();
    const identity = await identityPair("owner@example.com");
    await register(client, "known@example.com", identity);
    const wrongPassword = await client.post("/api/auth/login").send({
      email: "known@example.com",
      authSecret: await loginSecret("known@example.com", "incorrect-password"),
    });
    const unknownEmail = await client.post("/api/auth/login").send({
      email: "unknown@example.com",
      authSecret: await loginSecret("unknown@example.com", "incorrect-password"),
    });
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
  });

  it("returns the same prelogin shape for known and unknown email and rejects raw passwords", async () => {
    const client = apiClient();
    const identity = await identityPair("known@example.com");
    await register(client, "known@example.com", identity);
    const known = await client.post("/api/auth/prelogin").send({ email: "known@example.com" });
    const unknown = await client.post("/api/auth/prelogin").send({ email: "missing@example.com" });
    expect(Object.keys(known.body).sort()).toEqual(["kdfIterations", "kdfVersion"]);
    expect(unknown.body).toEqual({ kdfIterations: 600_000, kdfVersion: 1 });
    expect(known.body).toEqual({ kdfIterations: 100_000, kdfVersion: 1 });
    const rawPassword = await client.post("/api/auth/login").send({ email: "known@example.com", password: "a-raw-password-that-must-never-be-accepted" });
    expect(rawPassword.status).toBe(400);
  });

  it("enforces prelogin and per-account backup/password-change limits", async () => {
    const client = apiClient();
    const preloginStatuses: number[] = [];
    for (let index = 0; index < 31; index += 1) {
      preloginStatuses.push((await client.post("/api/auth/prelogin").send({ email: "limit@example.com" })).status);
    }
    expect(preloginStatuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(preloginStatuses[30]).toBe(429);

    const identity = await identityPair("limit-user@example.com");
    const created = await register(client, "limit-user@example.com", identity);
    const token = created.body.accessToken as string;
    const backupStatuses: number[] = [];
    for (let index = 0; index < 11; index += 1) {
      backupStatuses.push((await client.get("/api/identity-backup").set("authorization", `Bearer ${token}`)).status);
    }
    expect(backupStatuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(backupStatuses[10]).toBe(429);

    const changeStatuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      changeStatuses.push((await client.post("/api/auth/change-password").set("authorization", `Bearer ${token}`).send({})).status);
    }
    expect(changeStatuses.slice(0, 5).every((status) => status === 400)).toBe(true);
    expect(changeStatuses[5]).toBe(429);
  });

  it("serves only the caller backup and atomically changes credentials and token version", async () => {
    const client = apiClient();
    const email = "recover@example.com";
    const oldPassword = "correct-horse-battery";
    const identity = await identityPair(email, oldPassword);
    const created = await register(client, email, identity, oldPassword);
    expect(created.status).toBe(201);
    const token = created.body.accessToken as string;
    const backup = await client.get("/api/identity-backup").set("authorization", `Bearer ${token}`);
    expect(backup.status).toBe(200);
    expect(backup.body).toEqual(identity.backup);
    const stored = await pool.query("SELECT blob FROM identity_backups WHERE user_id = $1", [created.body.user.id]);
    expect(stored.rows[0]?.blob).toBe(identity.backup.blob);
    const otherEmail = "other-recover@example.com";
    const otherPassword = "another-correct-horse-battery";
    const otherIdentity = await identityPair(otherEmail, otherPassword);
    const otherCreated = await register(client, otherEmail, otherIdentity, otherPassword);
    const otherBackup = await client.get("/api/identity-backup").set("authorization", `Bearer ${otherCreated.body.accessToken as string}`);
    expect(otherBackup.body.fingerprint).toBe(otherIdentity.fingerprint);
    expect(otherBackup.body.fingerprint).not.toBe(identity.fingerprint);

    const wrongOld = await client.post("/api/auth/change-password").set("authorization", `Bearer ${token}`).send({
      oldAuthSecret: await loginSecret(email, "incorrect-old-password"),
      newAuthSecret: "n".repeat(43), newKdfIterations: 120_000,
      newBackup: identity.backup,
    });
    expect(wrongOld.status).toBe(401);
    expect((await client.post("/api/auth/login").send({ email, authSecret: await loginSecret(email, oldPassword) })).status).toBe(200);

    const nextPassword = "a-different-strong-password";
    const nextKeys = await deriveAccountKeys(nextPassword, email, 120_000);
    const changed = await client.post("/api/auth/change-password").set("authorization", `Bearer ${token}`).send({
      oldAuthSecret: await loginSecret(email, oldPassword),
      newAuthSecret: nextKeys.authSecret,
      newKdfIterations: 120_000,
      newBackup: { ...identity.backup, blob: Buffer.alloc(64, 1).toString("base64") },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).not.toHaveProperty("passwordHash");
    expect(changed.body).not.toHaveProperty("password_hash");
    expect(changed.body).not.toHaveProperty("newAuthSecret");
    expect((await client.get("/api/me").set("authorization", `Bearer ${token}`)).status).toBe(401);
    const newToken = changed.body.accessToken as string;
    expect((await client.get("/api/me").set("authorization", `Bearer ${newToken}`)).status).toBe(200);
    expect((await client.post("/api/auth/login").send({ email, authSecret: await loginSecret(email, oldPassword) })).status).toBe(401);
    const newLogin = await client.post("/api/auth/login").send({ email, authSecret: await loginSecret(email, nextPassword, 120_000) });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.fingerprint).toBe(identity.fingerprint);
    expect((await client.get("/api/identity-backup").set("authorization", `Bearer ${newToken}`)).body.blob).toBe(Buffer.alloc(64, 1).toString("base64"));
  });

  it("requires valid sessions on protected endpoints", async () => {
    const client = apiClient();
    const noToken = await client.get("/api/me");
    expect(noToken.status).toBe(401);
    const badToken = await client
      .get("/api/me")
      .set("authorization", "Bearer invalid");
    expect(badToken.status).toBe(401);
    const expiredToken = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("zerocloud")
      .setSubject(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime("0s")
      .sign(new TextEncoder().encode(jwtSecret));
    const expired = await client
      .get("/api/me")
      .set("authorization", `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);
  });

  it("updates a display name and returns only safe account fields", async () => {
    const client = apiClient();
    const email = "profile-update@example.com";
    const identity = await identityPair(email);
    const created = await register(client, email, identity);
    const token = created.body.accessToken as string;
    const unauthorized = await client.patch("/api/me").send({ displayName: "New Name" });
    expect(unauthorized.status).toBe(401);
    expect((await client.patch("/api/me").set("authorization", `Bearer ${token}`).send({ displayName: "   " })).status).toBe(400);
    expect((await client.patch("/api/me").set("authorization", `Bearer ${token}`).send({ displayName: "Name\nAdmin" })).status).toBe(400);
    const changed = await client.patch("/api/me").set("authorization", `Bearer ${token}`).send({ displayName: "  Updated Name  " });
    expect(changed.status).toBe(200);
    expect(changed.body.user.displayName).toBe("Updated Name");
    expect(changed.body.user.createdAt).toEqual(expect.any(String));
    expect(JSON.stringify(changed.body)).not.toMatch(/password_hash|passwordHash|authSecret|privateKey/i);
    const current = await client.get("/api/me").set("authorization", `Bearer ${token}`);
    expect(current.body.user.displayName).toBe("Updated Name");
    expect(JSON.stringify(current.body)).not.toMatch(/password_hash|passwordHash|authSecret|privateKey/i);
  });

  it("rate limits authentication attempts per client IP", async () => {
    const client = apiClient();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await client.post("/api/auth/login").send({
        email: "unknown@example.com",
        authSecret: "a".repeat(43),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("workspace API", () => {
  it("creates sealed workspace metadata with a self-wrapped key and lists its owner", async () => {
    const client = apiClient();
    const identity = await identityPair();
    const registered = await register(client, "owner@example.com", identity);
    const token = registered.body.accessToken as string;
    const id = crypto.randomUUID();
    const nameSealed = Buffer.from("sealed workspace name payload").toString(
      "base64",
    );
    const wrappedKey = Buffer.alloc(60, 2).toString("base64");
    const created = await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${token}`)
      .send({ id, nameSealed, wrappedKey });
    expect(created.status).toBe(201);

    const stored = await pool.query(
      "SELECT name_sealed FROM workspaces WHERE id = $1",
      [id],
    );
    expect(stored.rows[0]?.name_sealed).toBe(nameSealed);
    expect(JSON.stringify(stored.rows[0])).not.toContain("Research workspace");
    const keys = await pool.query(
      "SELECT wrapped_key, key_version FROM workspace_keys WHERE workspace_id = $1",
      [id],
    );
    expect(keys.rows).toEqual([{ wrapped_key: wrappedKey, key_version: 1 }]);

    const list = await client
      .get("/api/workspaces")
      .set("authorization", `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.workspaces).toEqual([
      { id, nameSealed, currentKeyVersion: 1, needsRotation: false, role: "owner" },
    ]);
    const detail = await client
      .get(`/api/workspaces/${id}`)
      .set("authorization", `Bearer ${token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.workspace.wrappedKey).toBe(wrappedKey);
    expect(detail.body.members[0].fingerprint).toBe(identity.fingerprint);
    expect(detail.body.members[0].publicKey).toBe(
      Buffer.from(identity.pair.publicKeyRaw).toString("base64"),
    );
  });

  it("returns 404 when a non-member requests a workspace", async () => {
    const client = apiClient();
    const ownerIdentity = await identityPair("owner@example.com");
    const outsiderIdentity = await identityPair("outsider@example.com");
    const owner = await register(client, "owner@example.com", ownerIdentity);
    const outsider = await register(
      client,
      "outsider@example.com",
      outsiderIdentity,
    );
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.from("sealed workspace title payload").toString(
          "base64",
        ),
        wrappedKey: Buffer.alloc(60, 3).toString("base64"),
      });
    const response = await client
      .get(`/api/workspaces/${workspaceId}`)
      .set("authorization", `Bearer ${outsider.body.accessToken as string}`);
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NOT_FOUND");
  });

  it("restricts invite, role, and removal administration to the owner", async () => {
    const client = apiClient();
    const owner = await register(client, "owner-b@example.com");
    const editor = await register(client, "editor-b@example.com");
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.alloc(40, 5).toString("base64"),
        wrappedKey: Buffer.alloc(60, 6).toString("base64"),
      });
    const editorInviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId: editorInviteId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 27).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    await client
      .post(`/api/invites/${editorInviteId}/accept`)
      .set("authorization", `Bearer ${editor.body.accessToken as string}`)
      .send({ wrappedForSelf: Buffer.alloc(60, 28).toString("base64") });
    const inviteId = crypto.randomUUID();
    const payload = {
      inviteId,
      role: "viewer",
      wrappedKey: Buffer.alloc(60, 7).toString("base64"),
      keyVersion: 1,
      expiresIn: "24h",
    };
    const forbiddenInvite = await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${editor.body.accessToken as string}`)
      .send(payload);
    expect(forbiddenInvite.status).toBe(403);
    const createdInvite = await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send(payload);
    expect(createdInvite.status).toBe(201);
    const ownerRoleInvite = await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({ ...payload, inviteId: crypto.randomUUID(), role: "owner" });
    expect(ownerRoleInvite.status).toBe(400);
    const forbiddenRole = await client
      .patch(
        `/api/workspaces/${workspaceId}/members/${owner.body.user.id as string}`,
      )
      .set("authorization", `Bearer ${editor.body.accessToken as string}`)
      .send({ role: "viewer" });
    expect(forbiddenRole.status).toBe(403);
    const forbiddenRemove = await client
      .delete(
        `/api/workspaces/${workspaceId}/members/${owner.body.user.id as string}`,
      )
      .set("authorization", `Bearer ${editor.body.accessToken as string}`)
      .send({ newVersion: 2, nameSealed: Buffer.alloc(40, 61).toString("base64"), wrappedKeys: [{ userId: editor.body.user.id as string, wrappedKey: Buffer.alloc(60, 62).toString("base64") }] });
    expect(forbiddenRemove.status).toBe(403);
    const forbiddenRevoke = await client
      .delete(`/api/workspaces/${workspaceId}/invites/${inviteId}`)
      .set("authorization", `Bearer ${editor.body.accessToken as string}`);
    expect(forbiddenRevoke.status).toBe(403);
  });

  it("accepts an invite once, assigns its role, and rejects reuse", async () => {
    const client = apiClient();
    const owner = await register(client, "invite-owner@example.com");
    const invitee = await register(client, "invitee@example.com");
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.alloc(40, 8).toString("base64"),
        wrappedKey: Buffer.alloc(60, 9).toString("base64"),
      });
    const inviteId = crypto.randomUUID();
    const wrappedKey = Buffer.alloc(60, 10).toString("base64");
    const created = await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId,
        role: "viewer",
        wrappedKey,
        keyVersion: 1,
        expiresIn: "24h",
      });
    expect(created.status).toBe(201);
    const accepted = await client
      .post(`/api/invites/${inviteId}/accept`)
      .set("authorization", `Bearer ${invitee.body.accessToken as string}`)
      .send({ wrappedForSelf: Buffer.alloc(60, 11).toString("base64") });
    expect(accepted.status).toBe(200);
    expect(accepted.body.role).toBe("viewer");
    expect(
      (
        await client
          .post(`/api/invites/${inviteId}/accept`)
          .set("authorization", `Bearer ${owner.body.accessToken as string}`)
          .send({ wrappedForSelf: Buffer.alloc(60, 12).toString("base64") })
      ).status,
    ).toBe(404);
    const storedKey = await pool.query(
      "SELECT wrapped_key FROM workspace_keys WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, invitee.body.user.id],
    );
    expect(storedKey.rows[0]?.wrapped_key).toBe(
      Buffer.alloc(60, 11).toString("base64"),
    );
  });

  it("does not consume an invite when an existing member tries to accept it", async () => {
    const client = apiClient();
    const owner = await register(client, "already-owner@example.com");
    const outsider = await register(client, "already-outside@example.com");
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.alloc(40, 13).toString("base64"),
        wrappedKey: Buffer.alloc(60, 14).toString("base64"),
      });
    const inviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 15).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    expect(
      (
        await client
          .post(`/api/invites/${inviteId}/accept`)
          .set("authorization", `Bearer ${owner.body.accessToken as string}`)
          .send({ wrappedForSelf: Buffer.alloc(60, 16).toString("base64") })
      ).status,
    ).toBe(409);
    expect(
      (
        await client
          .post(`/api/invites/${inviteId}/accept`)
          .set("authorization", `Bearer ${outsider.body.accessToken as string}`)
          .send({ wrappedForSelf: Buffer.alloc(60, 17).toString("base64") })
      ).status,
    ).toBe(200);
  });

  it("serializes simultaneous invite redemption so only one account succeeds", async () => {
    const client = apiClient();
    const owner = await register(client, "race-owner@example.com");
    const first = await register(client, "race-first@example.com");
    const second = await register(client, "race-second@example.com");
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.alloc(40, 18).toString("base64"),
        wrappedKey: Buffer.alloc(60, 19).toString("base64"),
      });
    const inviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 20).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    const responses = await Promise.all(
      [first, second].map((account) =>
        client
          .post(`/api/invites/${inviteId}/accept`)
          .set("authorization", `Bearer ${account.body.accessToken as string}`)
          .send({ wrappedForSelf: Buffer.alloc(60, 21).toString("base64") }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 404,
    ]);
  });

  it("revokes invites and removes a member's wrapped workspace key", async () => {
    const client = apiClient();
    const owner = await register(client, "remove-owner@example.com");
    const member = await register(client, "remove-member@example.com");
    const workspaceId = crypto.randomUUID();
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        id: workspaceId,
        nameSealed: Buffer.alloc(40, 22).toString("base64"),
        wrappedKey: Buffer.alloc(60, 23).toString("base64"),
      });
    const inviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 24).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    const revoked = await client
      .delete(`/api/workspaces/${workspaceId}/invites/${inviteId}`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`);
    expect(revoked.status).toBe(200);
    expect(
      (
        await client
          .get(`/api/invites/${inviteId}`)
          .set("authorization", `Bearer ${member.body.accessToken as string}`)
      ).status,
    ).toBe(404);
    const expiredInviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId: expiredInviteId,
        role: "viewer",
        wrappedKey: Buffer.alloc(60, 36).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    await pool.query(
      "UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [expiredInviteId],
    );
    const expiredAccept = await client
      .post(`/api/invites/${expiredInviteId}/accept`)
      .set("authorization", `Bearer ${member.body.accessToken as string}`)
      .send({ wrappedForSelf: Buffer.alloc(60, 37).toString("base64") });
    expect(expiredAccept.status).toBe(404);
    const anotherId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        inviteId: anotherId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 25).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    await client
      .post(`/api/invites/${anotherId}/accept`)
      .set("authorization", `Bearer ${member.body.accessToken as string}`)
      .send({ wrappedForSelf: Buffer.alloc(60, 26).toString("base64") });
    const removed = await client
      .delete(
        `/api/workspaces/${workspaceId}/members/${member.body.user.id as string}`,
      )
      .set("authorization", `Bearer ${owner.body.accessToken as string}`);
    expect(removed.status).toBe(400);
    const preparedRemoval = await client
      .delete(`/api/workspaces/${workspaceId}/members/${member.body.user.id as string}`)
      .set("authorization", `Bearer ${owner.body.accessToken as string}`)
      .send({
        newVersion: 2,
        nameSealed: Buffer.alloc(40, 28).toString("base64"),
        wrappedKeys: [{ userId: owner.body.user.id as string, wrappedKey: Buffer.alloc(60, 29).toString("base64") }],
      });
    expect(preparedRemoval.status).toBe(200);
    expect(preparedRemoval.body.version).toBe(2);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM workspace_keys WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, member.body.user.id],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await client
          .get(`/api/workspaces/${workspaceId}`)
          .set("authorization", `Bearer ${member.body.accessToken as string}`)
      ).status,
    ).toBe(404);
  });
});

describe("workspace key rotation", () => {
  it("rotates keys transactionally, serves all versions, and rejects old-version invites", async () => {
    const client = apiClient();
    const owner = await register(client, "rotate-owner@example.com");
    const member = await register(client, "rotate-member@example.com");
    const workspaceId = crypto.randomUUID();
    const ownerToken = owner.body.accessToken as string;
    const memberToken = member.body.accessToken as string;
    await client.post("/api/workspaces").set("authorization", `Bearer ${ownerToken}`).send({
      id: workspaceId,
      nameSealed: Buffer.alloc(40, 41).toString("base64"),
      wrappedKey: Buffer.alloc(60, 42).toString("base64"),
    });
    const staleInviteId = crypto.randomUUID();
    await client.post(`/api/workspaces/${workspaceId}/invites`).set("authorization", `Bearer ${ownerToken}`).send({
      inviteId: staleInviteId,
      role: "editor",
      wrappedKey: Buffer.alloc(60, 43).toString("base64"),
      keyVersion: 1,
    });
    const rotateBody = {
      newVersion: 2,
      nameSealed: Buffer.alloc(40, 44).toString("base64"),
      wrappedKeys: [
        { userId: owner.body.user.id as string, wrappedKey: Buffer.alloc(60, 45).toString("base64") },
      ],
    };
    const missingRecipient = await client.post(`/api/workspaces/${workspaceId}/rotate`).set("authorization", `Bearer ${ownerToken}`).send({ ...rotateBody, wrappedKeys: [] });
    expect(missingRecipient.status).toBe(409);
    expect(missingRecipient.body.code).toBe("MEMBERS_CHANGED");
    const unchanged = await client.get(`/api/workspaces/${workspaceId}`).set("authorization", `Bearer ${ownerToken}`);
    expect(unchanged.body.workspace.currentKeyVersion).toBe(1);
    const rotated = await client.post(`/api/workspaces/${workspaceId}/rotate`).set("authorization", `Bearer ${ownerToken}`).send(rotateBody);
    expect(rotated.status).toBe(200);
    expect(rotated.body).toMatchObject({ version: 2, needsRotation: false });
    const keys = await client.get(`/api/workspaces/${workspaceId}/keys`).set("authorization", `Bearer ${ownerToken}`);
    expect(keys.status).toBe(200);
    expect(keys.body.keys.map((entry: { keyVersion: number }) => entry.keyVersion)).toEqual([1, 2]);
    const staleAccept = await client.post(`/api/invites/${staleInviteId}/accept`).set("authorization", `Bearer ${memberToken}`).send({ wrappedForSelf: Buffer.alloc(60, 46).toString("base64") });
    expect(staleAccept.status).toBe(404);
  });

  it("requires rotation payloads for removal and marks a leaving member for rotation", async () => {
    const client = apiClient();
    const owner = await register(client, "leave-owner@example.com");
    const member = await register(client, "leave-member@example.com");
    const workspaceId = crypto.randomUUID();
    const ownerToken = owner.body.accessToken as string;
    const memberToken = member.body.accessToken as string;
    await client.post("/api/workspaces").set("authorization", `Bearer ${ownerToken}`).send({
      id: workspaceId,
      nameSealed: Buffer.alloc(40, 47).toString("base64"),
      wrappedKey: Buffer.alloc(60, 48).toString("base64"),
    });
    const inviteId = crypto.randomUUID();
    await client.post(`/api/workspaces/${workspaceId}/invites`).set("authorization", `Bearer ${ownerToken}`).send({
      inviteId,
      role: "editor",
      wrappedKey: Buffer.alloc(60, 49).toString("base64"),
      keyVersion: 1,
    });
    await client.post(`/api/invites/${inviteId}/accept`).set("authorization", `Bearer ${memberToken}`).send({ wrappedForSelf: Buffer.alloc(60, 50).toString("base64") });
    const left = await client.post(`/api/workspaces/${workspaceId}/leave`).set("authorization", `Bearer ${memberToken}`).send({});
    expect(left.status).toBe(200);
    expect(left.body.needsRotation).toBe(true);
    const detail = await client.get(`/api/workspaces/${workspaceId}`).set("authorization", `Bearer ${ownerToken}`);
    expect(detail.body.workspace.needsRotation).toBe(true);
    const noPayload = await client.delete(`/api/workspaces/${workspaceId}/members/${member.body.user.id as string}`).set("authorization", `Bearer ${ownerToken}`);
    expect(noPayload.status).toBe(400);
  });

  it("serializes concurrent rotations at one version", async () => {
    const client = apiClient();
    const owner = await register(client, "concurrent-rotate@example.com");
    const token = owner.body.accessToken as string;
    const workspaceId = crypto.randomUUID();
    await client.post("/api/workspaces").set("authorization", `Bearer ${token}`).send({
      id: workspaceId,
      nameSealed: Buffer.alloc(40, 51).toString("base64"),
      wrappedKey: Buffer.alloc(60, 52).toString("base64"),
    });
    const body = {
      newVersion: 2,
      nameSealed: Buffer.alloc(40, 53).toString("base64"),
      wrappedKeys: [{ userId: owner.body.user.id as string, wrappedKey: Buffer.alloc(60, 54).toString("base64") }],
    };
    const results = await Promise.all([
      client.post(`/api/workspaces/${workspaceId}/rotate`).set("authorization", `Bearer ${token}`).send(body),
      client.post(`/api/workspaces/${workspaceId}/rotate`).set("authorization", `Bearer ${token}`).send(body),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  });
});

describe("authenticated workspace signaling", () => {
  it("rejects nearby messages on authenticated signaling", async () => {
    const hub = new WorkspaceHub(pool, jwtSecret);
    const account = await register(apiClient(), "nearby-disabled@example.com");
    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (socket) => hub.accept(socket));
    await once(server, "listening");
    const socket = await openAuthenticatedSocket(server, account.body.accessToken as string);
    const messages: unknown[] = [];
    socket.on("message", (message) => messages.push(JSON.parse(message.toString()) as unknown));
    try {
      socket.send(JSON.stringify({ type: "nearby-enable", peerId: crypto.randomUUID(), alias: "Anonymous" }));
      socket.send(JSON.stringify({ type: "nearby-disable" }));
      socket.send(JSON.stringify({ type: "nearby-signal", to: crypto.randomUUID(), data: { kind: "connect-request" } }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(messages.some((value) => typeof value === "object" && value !== null && "type" in value && String(value.type).startsWith("nearby-"))).toBe(false);
    } finally {
      socket.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("closes sockets that do not authenticate within five seconds", async () => {
    const hub = new WorkspaceHub(pool, jwtSecret);
    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (socket) => hub.accept(socket));
    await once(server, "listening");
    const address = server.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const closed = new Promise<number>((resolve) =>
      socket.once("close", (code) => resolve(code)),
    );
    expect(await closed).toBe(4401);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 8000);

  it("refuses non-members and never relays signals across workspace rooms", async () => {
    const hub = new WorkspaceHub(pool, jwtSecret);
    const app = express();
    app.use(express.json({ limit: "64kb" }));
    app.use("/api", createApiRouter(pool, testConfig, hub));
    const client = request(app);
    const owner = await register(client, "socket-owner@example.com");
    const member = await register(client, "socket-member@example.com");
    const outsider = await register(client, "socket-outsider@example.com");
    const firstWorkspaceId = crypto.randomUUID();
    const secondWorkspaceId = crypto.randomUUID();
    const ownerToken = owner.body.accessToken as string;
    const memberToken = member.body.accessToken as string;
    const outsiderToken = outsider.body.accessToken as string;
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${ownerToken}`)
      .send({
        id: firstWorkspaceId,
        nameSealed: Buffer.alloc(40, 30).toString("base64"),
        wrappedKey: Buffer.alloc(60, 31).toString("base64"),
      });
    const inviteId = crypto.randomUUID();
    await client
      .post(`/api/workspaces/${firstWorkspaceId}/invites`)
      .set("authorization", `Bearer ${ownerToken}`)
      .send({
        inviteId,
        role: "editor",
        wrappedKey: Buffer.alloc(60, 32).toString("base64"),
        keyVersion: 1,
        expiresIn: "24h",
      });
    await client
      .post(`/api/invites/${inviteId}/accept`)
      .set("authorization", `Bearer ${memberToken}`)
      .send({ wrappedForSelf: Buffer.alloc(60, 33).toString("base64") });
    await client
      .post("/api/workspaces")
      .set("authorization", `Bearer ${outsiderToken}`)
      .send({
        id: secondWorkspaceId,
        nameSealed: Buffer.alloc(40, 34).toString("base64"),
        wrappedKey: Buffer.alloc(60, 35).toString("base64"),
      });

    const server = new WebSocketServer({ port: 0 });
    server.on("connection", (socket) => hub.accept(socket));
    await once(server, "listening");
    const sockets: WebSocket[] = [];
    try {
      const ownerSocket = await openAuthenticatedSocket(server, ownerToken);
      sockets.push(ownerSocket);
      const ownerPeerId = crypto.randomUUID();
      const ownerJoined = nextSocketMessage(ownerSocket);
      ownerSocket.send(
        JSON.stringify({
          type: "join",
          workspaceId: firstWorkspaceId,
          peerId: ownerPeerId,
        }),
      );
      expect((await ownerJoined).type).toBe("joined");

      const memberSocket = await openAuthenticatedSocket(server, memberToken);
      sockets.push(memberSocket);
      const memberPeerId = crypto.randomUUID();
      const joined = nextSocketMessage(memberSocket);
      const peerJoined = nextSocketMessage(ownerSocket);
      memberSocket.send(
        JSON.stringify({
          type: "join",
          workspaceId: firstWorkspaceId,
          peerId: memberPeerId,
        }),
      );
      expect((await joined).type).toBe("joined");
      expect((await peerJoined).type).toBe("peer-joined");

      const ownerRoleChanged = nextSocketMessage(ownerSocket);
      const memberRoleChanged = nextSocketMessage(memberSocket);
      const roleResponse = await client
        .patch(
          `/api/workspaces/${firstWorkspaceId}/members/${member.body.user.id as string}`,
        )
        .set("authorization", `Bearer ${ownerToken}`)
        .send({ role: "viewer" });
      expect(roleResponse.status).toBe(200);
      expect((await ownerRoleChanged).type).toBe("role-changed");
      expect((await memberRoleChanged).type).toBe("role-changed");

      const outsiderSocket = await openAuthenticatedSocket(
        server,
        outsiderToken,
      );
      sockets.push(outsiderSocket);
      const outsiderPeerId = crypto.randomUUID();
      const outsiderJoined = nextSocketMessage(outsiderSocket);
      outsiderSocket.send(
        JSON.stringify({
          type: "join",
          workspaceId: secondWorkspaceId,
          peerId: outsiderPeerId,
        }),
      );
      expect((await outsiderJoined).type).toBe("joined");
      const crossRoomResult = nextSocketMessage(ownerSocket);
      ownerSocket.send(
        JSON.stringify({
          type: "signal",
          to: outsiderPeerId,
          data: { kind: "offer", sdp: "private sdp" },
        }),
      );
      const rejected = await crossRoomResult;
      expect(rejected).toMatchObject({ type: "error", code: "PEER_NOT_FOUND" });

      const nonMemberSocket = await openAuthenticatedSocket(
        server,
        outsiderToken,
      );
      sockets.push(nonMemberSocket);
      const nonMemberJoined = nextSocketMessage(nonMemberSocket);
      nonMemberSocket.send(
        JSON.stringify({
          type: "join",
          workspaceId: firstWorkspaceId,
          peerId: crypto.randomUUID(),
        }),
      );
      expect(await nonMemberJoined).toMatchObject({
        type: "error",
        code: "NOT_A_MEMBER",
      });

      const memberKicked = nextSocketMessage(memberSocket, "kicked");
      const ownerMemberRemoved = nextSocketMessage(
        ownerSocket,
        "member-removed",
      );
      const ownerPeerLeft = nextSocketMessage(ownerSocket, "peer-left");
      const removal = await client
        .delete(
          `/api/workspaces/${firstWorkspaceId}/members/${member.body.user.id as string}`,
        )
        .set("authorization", `Bearer ${ownerToken}`)
        .send({ newVersion: 2, nameSealed: Buffer.alloc(40, 63).toString("base64"), wrappedKeys: [{ userId: owner.body.user.id as string, wrappedKey: Buffer.alloc(60, 64).toString("base64") }] });
      expect(removal.status).toBe(200);
      expect((await memberKicked).type).toBe("kicked");
      expect((await ownerMemberRemoved).type).toBe("member-removed");
      expect((await ownerPeerLeft).type).toBe("peer-left");
      const removedSocket = await openAuthenticatedSocket(server, memberToken);
      sockets.push(removedSocket);
      const rejoinResponse = nextSocketMessage(removedSocket);
      removedSocket.send(
        JSON.stringify({
          type: "join",
          workspaceId: firstWorkspaceId,
          peerId: crypto.randomUUID(),
        }),
      );
      expect(await rejoinResponse).toMatchObject({
        type: "error",
        code: "NOT_A_MEMBER",
      });
    } finally {
      for (const socket of sockets) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
