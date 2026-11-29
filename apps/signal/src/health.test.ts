import express from "express";
import cors from "cors";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createHealthHandler } from "./health.js";

describe("health endpoint", () => {
  it("reports a slow database as waking with HTTP 200", async () => {
    const app = express();
    app.get("/health", createHealthHandler(
      { status: async () => "waking" },
      { BUILD_SHA: "abc123", BUILD_TIME: "2026-11-01T00:00:00.000Z" },
      1000,
      () => 5000,
      () => ({ sockets: 2, enabled: 1, groups: 1 }),
    ));
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "waking",
      uptime: 4,
      db: "waking",
      build: { sha: "abc123", time: "2026-11-01T00:00:00.000Z" },
      nearby: { sockets: 2, enabled: 1, groups: 1 },
    });
  });

  it("reports a down database with HTTP 503", async () => {
    const app = express();
    app.get("/health", createHealthHandler(
      { status: async () => "down" },
      { BUILD_SHA: "abc123", BUILD_TIME: "now" },
      Date.now(),
    ));
    const response = await request(app).get("/health");
    expect(response.status).toBe(503);
    expect(response.body.db).toBe("down");
  });

  it("serves the same status payload with region and normal CORS handling", async () => {
    const app = express();
    app.use(cors({ origin: "https://web.example.test" }));
    const handler = createHealthHandler(
      { status: async () => "up" },
      { BUILD_SHA: "beef", BUILD_TIME: "now", REGION: "asia-south1" },
      1000,
      () => 5000,
      () => ({ sockets: 0, enabled: 0, groups: 0 }),
    );
    app.get("/health", handler);
    app.get("/api/status", handler);
    const health = await request(app).get("/health").set("Origin", "https://web.example.test");
    const status = await request(app).get("/api/status").set("Origin", "https://web.example.test");
    expect(status.body).toEqual({ ...health.body, region: "asia-south1" });
    expect(status.headers["access-control-allow-origin"]).toBe("https://web.example.test");
    expect(status.headers["cache-control"]).toBe("no-store");
  });
});
