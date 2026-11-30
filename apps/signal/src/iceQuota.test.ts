import { describe, expect, it } from "vitest";
import { AnonymousIceQuota } from "./iceQuota.js";

describe("anonymous TURN issuance caps", () => {
  it("enforces 20 issues per IP in a rolling hour", () => {
    const quota = new AnonymousIceQuota();
    for (let count = 0; count < 20; count += 1) expect(quota.consume("ip-a", count, 20, 500)).toBe(true);
    expect(quota.consume("ip-a", 21, 20, 500)).toBe(false);
    expect(quota.consume("ip-b", 21, 20, 500)).toBe(true);
    expect(quota.consume("ip-a", 60 * 60_000 + 1, 20, 500)).toBe(true);
  });

  it("enforces a shared daily cap and rolls it over at UTC midnight", () => {
    const quota = new AnonymousIceQuota();
    const beforeMidnight = Date.UTC(2026, 10, 30, 23, 59, 59);
    expect(quota.consume("ip-a", beforeMidnight, 20, 1)).toBe(true);
    expect(quota.consume("ip-b", beforeMidnight + 100, 20, 1)).toBe(false);
    expect(quota.consume("ip-b", Date.UTC(2026, 11, 1, 0, 0, 1), 20, 1)).toBe(true);
  });
});
