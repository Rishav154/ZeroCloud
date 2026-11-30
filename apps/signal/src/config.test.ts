import { describe, expect, it } from "vitest";
import { parseEnvironment } from "./environment.js";

const validProduction = {
  NODE_ENV: "production",
  PORT: "4000",
  DATABASE_URL: "postgresql://app:password@pool.example.test/app",
  DIRECT_DATABASE_URL: "postgresql://app:password@db.example.test/app",
  DATABASE_SSL: "true",
  ALLOWED_ORIGIN: "https://app.example.test",
  WEB_ORIGIN: "https://app.example.test",
  JWT_SECRET: "production-test-secret-that-is-long-enough-123",
  NEARBY_SECRET: "nearby-production-test-secret-is-long-enough-123",
};

describe("production environment validation", () => {
  it("accepts a complete secure production configuration", () => {
    expect(parseEnvironment(validProduction).NODE_ENV).toBe("production");
  });

  it.each([
    ["short JWT secret", { JWT_SECRET: "short" }, "JWT_SECRET"],
    ["example JWT placeholder", { JWT_SECRET: "replace-this-with-a-random-secret-at-least-32-chars" }, "placeholder"],
    ["HTTP allowed origin", { ALLOWED_ORIGIN: "http://example.test" }, "HTTPS"],
    ["HTTP web origin", { WEB_ORIGIN: "http://example.test" }, "HTTPS"],
    ["missing application URL", { DATABASE_URL: undefined }, "DATABASE_URL"],
  ])("rejects %s", (_label, override, expected) => {
    const values = { ...validProduction, ...override };
    try {
      parseEnvironment(values);
      throw new Error("Expected production config validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(expected);
    }
  });

  it("allows localhost HTTP origins in development", () => {
    const local = parseEnvironment({
      ...validProduction,
      NODE_ENV: "development",
      ALLOWED_ORIGIN: "http://localhost:3000",
      WEB_ORIGIN: "http://localhost:3000",
    });
    expect(local.ALLOWED_ORIGIN).toBe("http://localhost:3000");
  });

  it("requires all Google OAuth environment values only when enabled", () => {
    expect(parseEnvironment(validProduction).GOOGLE_AUTH_ENABLED).toBe(false);
    expect(() => parseEnvironment({ ...validProduction, GOOGLE_AUTH_ENABLED: "true" })).toThrow("GOOGLE_CLIENT_ID");
    const enabled = parseEnvironment({
      ...validProduction,
      GOOGLE_AUTH_ENABLED: "true",
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      GOOGLE_REDIRECT_URI: "https://signal.example.test/api/auth/google/callback",
    });
    expect(enabled.GOOGLE_AUTH_ENABLED).toBe(true);
  });

  it("requires HTTPS for production Google redirects", () => {
    expect(() => parseEnvironment({
      ...validProduction,
      GOOGLE_AUTH_ENABLED: "true",
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      GOOGLE_REDIRECT_URI: "http://signal.example.test/api/auth/google/callback",
    })).toThrow("GOOGLE_REDIRECT_URI");
  });

  it("requires server-side provider credentials and complete static ICE settings", () => {
    expect(() => parseEnvironment({ ...validProduction, ICE_MODE: "provider" })).toThrow("CLOUDFLARE_TURN_KEY_ID");
    expect(() => parseEnvironment({ ...validProduction, ICE_MODE: "static" })).toThrow("TURN_URLS");
    expect(parseEnvironment({ ...validProduction, ICE_MODE: "provider", CLOUDFLARE_TURN_KEY_ID: "key", CLOUDFLARE_TURN_API_TOKEN: "server-secret" }).ICE_MODE).toBe("provider");
  });
});
