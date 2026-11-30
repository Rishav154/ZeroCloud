import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, sanitizeRequestUrl } from "./logging.js";

describe("structured log redaction", () => {
  it("strips OAuth callback query parameters from request logs", () => {
    const url = "/api/auth/google/callback?code=private-code&state=private-state&ticket=private-ticket";
    const sanitized = sanitizeRequestUrl(url);
    expect(sanitized).toBe("/api/auth/google/callback");
    expect(sanitized).not.toContain("private-code");
    expect(sanitized).not.toContain("private-state");
    expect(sanitized).not.toContain("private-ticket");
  });

  it("redacts sensitive fields from a sample request", () => {
    let output = "";
    const destination = new Writable({
      write(chunk: Uint8Array, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const logger = createLogger(destination);
    logger.info({
      request: {
        headers: { authorization: "Bearer authorization-secret", cookie: "zerocloud_google_flow=flow-cookie-secret" },
        body: {
          password: "password-secret",
          authSecret: "auth-secret-value",
          oldAuthSecret: "old-auth-secret-value",
          newAuthSecret: "new-auth-secret-value",
          backup: "backup-secret-value",
          blob: "blob-secret-value",
          newBackup: "new-backup-secret-value",
          token: "token-secret",
          ticket: "ticket-secret",
          code: "oauth-code-secret",
          roomCode: "K7Q2MX",
          room_code: "K7Q2MX",
          state: "oauth-state-secret",
          id_token: "id-token-secret",
          access_token: "access-token-secret",
          client_secret: "client-secret-value",
          nonce: "oauth-nonce-secret",
          code_verifier: "pkce-verifier-secret",
          wrappedKey: "wrapped-key-secret",
          sealed: "sealed-secret",
          secret: "invite-secret",
          nameSealed: "workspace-name-secret",
        },
      },
    }, "sample request");

    for (const value of [
      "authorization-secret",
      "flow-cookie-secret",
      "password-secret",
      "auth-secret-value",
      "old-auth-secret-value",
      "new-auth-secret-value",
      "backup-secret-value",
      "blob-secret-value",
      "new-backup-secret-value",
      "token-secret",
      "ticket-secret",
      "oauth-code-secret",
      "K7Q2MX",
      "oauth-state-secret",
      "id-token-secret",
      "access-token-secret",
      "client-secret-value",
      "oauth-nonce-secret",
      "pkce-verifier-secret",
      "wrapped-key-secret",
      "sealed-secret",
      "invite-secret",
      "workspace-name-secret",
    ]) {
      expect(output).not.toContain(value);
    }
    expect(output.match(/\[REDACTED\]/g)).toHaveLength(24);
  });

  it("allows only the short nearby group ID in nearby diagnostics", () => {
    let output = "";
    const destination = new Writable({ write(chunk: Uint8Array, _encoding, callback) { output += chunk.toString(); callback(); } });
    const logger = createLogger(destination);
    const groupKey = "0123456789abcdef".repeat(4);
    logger.debug({ groupId: groupKey.slice(0, 6), event: "nearby-enabled" }, "nearby event");
    expect(output).toContain('"groupId":"012345"');
    expect(output).not.toContain(groupKey);
    expect(output).not.toContain("198.51.100.42");
  });
});
