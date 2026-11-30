import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApiRouter } from "./api.js";
import { createSessionToken } from "./auth/session.js";
import { issueIceServers } from "./iceServers.js";

const secret = "x".repeat(32);
const providerConfig = { ICE_MODE: "provider" as const, ICE_STUN_URLS: "stun:stun.example.test", CLOUDFLARE_TURN_KEY_ID: "key-id", CLOUDFLARE_TURN_API_TOKEN: "server-secret", TURN_URLS: "" };

describe("server-issued ICE configuration", () => {
  it("requests short-lived provider credentials without exposing the API token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ iceServers: [{ urls: "turn:turn.example.test", username: "temporary-user", credential: "temporary-password" }] }), { status: 200 }));
    const result = await issueIceServers(providerConfig, fetcher, 900);
    expect(result.ttlSeconds).toBe(900);
    expect(result.relayAvailable).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("generate-ice-servers"), expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer server-secret" }), body: JSON.stringify({ ttl: 900 }) }));
    expect(JSON.stringify(result)).not.toContain("server-secret");
  });

  it("serves ICE only to authenticated users and enforces 30 requests per user per minute", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ iceServers: [{ urls: "turn:turn.example.test", username: "u", credential: "p" }] }), { status: 200 }));
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ token_version: 0 }] }) } as never;
    const app = express();
    app.use("/api", createApiRouter(pool, { JWT_SECRET: secret, ...providerConfig, ICE_FETCH: fetcher }));
    const token = await createSessionToken("00000000-0000-4000-8000-000000000001", secret, 0);
    expect((await request(app).get("/api/ice-servers")).status).toBe(401);
    const first = await request(app).get("/api/ice-servers").set("Authorization", `Bearer ${token}`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ttlSeconds: 900, iceServers: [{ urls: "stun:stun.example.test" }, { urls: "turn:turn.example.test", username: "u", credential: "p" }] });
    for (let index = 1; index < 30; index += 1) expect((await request(app).get("/api/ice-servers").set("Authorization", `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get("/api/ice-servers").set("Authorization", `Bearer ${token}`)).status).toBe(429);
  });
});
