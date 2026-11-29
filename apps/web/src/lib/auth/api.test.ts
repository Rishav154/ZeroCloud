import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAccount } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("account API client password gate", () => {
  it("rejects a weak or blocklisted registration password before making a request", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(registerAccount({ email: "test@example.com", displayName: "Test", password: "password12345" })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
