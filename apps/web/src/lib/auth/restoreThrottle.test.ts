import { afterEach, describe, expect, it } from "vitest";
import { isRestoreThrottled, recordRestoreFailure, resetRestoreThrottle } from "./restoreThrottle";

afterEach(() => resetRestoreThrottle());

describe("Google vault restore throttle", () => {
  it("blocks for 30 seconds after five failed password attempts", () => {
    for (let attempt = 0; attempt < 4; attempt += 1) expect(recordRestoreFailure(1000 + attempt)).toBe(false);
    expect(recordRestoreFailure(2000)).toBe(true);
    expect(isRestoreThrottled(31_999)).toBe(true);
    expect(isRestoreThrottled(32_000)).toBe(false);
    expect(recordRestoreFailure(32_001)).toBe(false);
  });
});
