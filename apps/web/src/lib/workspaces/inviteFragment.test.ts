import { describe, expect, it, vi } from "vitest";
import { captureInviteSecret } from "./inviteFragment";

describe("invite fragment handling", () => {
  it("clears the one-time invite secret from the URL and returns it only to memory", () => {
    const secret = "secret-value-that-must-not-be-persisted";
    const location = { pathname: "/join/invite-id", search: "", hash: `#${secret}` };
    const history = { replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => { location.hash = ""; expect(url).toBe("/join/invite-id"); }) };
    const originalLog = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const local = { setItem: vi.fn(), getItem: vi.fn(), removeItem: vi.fn() };
    const session = { setItem: vi.fn(), getItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    const result = captureInviteSecret(location, history);
    expect(result).toBe(secret);
    expect(location.hash).toBe("");
    expect(local.setItem).not.toHaveBeenCalled();
    expect(session.setItem).not.toHaveBeenCalled();
    expect(originalLog.mock.calls.flat().join(" ")).not.toContain(secret);
    originalLog.mockRestore();
    vi.unstubAllGlobals();
  });
});
