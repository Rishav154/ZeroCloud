import { describe, expect, it } from "vitest";
import { classifyRequestFailure, MAX_CHECK_ATTEMPTS, statusClass, statusLabel } from "./checks";

describe("preflight classification and limits", () => {
  it("classifies CORS, blocked requests, unreachable hosts, timeouts, and HTTP errors", () => {
    expect(classifyRequestFailure({ corsProbeResolved: true, websocketReachable: false })).toContain("Blocked by CORS");
    expect(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: true })).toContain("content blocker");
    expect(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: false })).toContain("Server unreachable");
    expect(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: false, timedOut: true })).toContain("timed out");
    expect(classifyRequestFailure({ corsProbeResolved: false, websocketReachable: false, httpStatus: 503 })).toContain("503");
  });

  it("caps a check at three attempts and maps states to text and visible colors", () => {
    expect(MAX_CHECK_ATTEMPTS).toBe(3);
    expect(statusLabel("green")).toBe("OK");
    expect(statusLabel("amber")).toBe("CHECK");
    expect(statusLabel("red")).toBe("FAIL");
    expect(statusClass("green")).toContain("ring-emerald");
    expect(statusClass("red")).toContain("ring-rose");
  });
});
