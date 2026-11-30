import { describe, expect, it, vi } from "vitest";
import { readAndClearGoogleFragment } from "./googleFragment";

describe("Google callback fragment", () => {
  it("captures the ticket and popup channel in memory and immediately clears the URL", () => {
    const ticket = "ticket-value-123";
    const channel = "zcg_AAAAAAAAAAAAAAAAAAAAAA";
    const location = { pathname: "/auth/google", search: "", hash: `#ticket=${ticket}&channel=${channel}` };
    const history = { replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => { location.hash = ""; expect(url).toBe("/auth/google"); }) };
    const result = readAndClearGoogleFragment(location, history);
    expect(result).toEqual({ ticket, channelName: channel, error: null });
    expect(location.hash).toBe("");
    expect(result.ticket).not.toContain("id_token");
  });
});
