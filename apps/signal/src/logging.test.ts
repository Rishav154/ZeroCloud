import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logging.js";

describe("structured log redaction", () => {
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
        headers: { authorization: "Bearer authorization-secret" },
        body: {
          password: "password-secret",
          authSecret: "auth-secret-value",
          oldAuthSecret: "old-auth-secret-value",
          newAuthSecret: "new-auth-secret-value",
          backup: "backup-secret-value",
          blob: "blob-secret-value",
          newBackup: "new-backup-secret-value",
          token: "token-secret",
          wrappedKey: "wrapped-key-secret",
          sealed: "sealed-secret",
          secret: "invite-secret",
          nameSealed: "workspace-name-secret",
        },
      },
    }, "sample request");

    for (const value of [
      "authorization-secret",
      "password-secret",
      "auth-secret-value",
      "old-auth-secret-value",
      "new-auth-secret-value",
      "backup-secret-value",
      "blob-secret-value",
      "new-backup-secret-value",
      "token-secret",
      "wrapped-key-secret",
      "sealed-secret",
      "invite-secret",
      "workspace-name-secret",
    ]) {
      expect(output).not.toContain(value);
    }
    expect(output.match(/\[REDACTED\]/g)).toHaveLength(13);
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
