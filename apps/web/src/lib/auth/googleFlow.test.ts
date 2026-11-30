import { describe, expect, it, vi } from "vitest";
import {
  createGoogleChannelName,
  GOOGLE_INVITE_REDIRECT_WARNING,
  googleStartUrl,
  openGoogleSignInPopup,
} from "./googleFlow";

type FakeChannel = {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  closed: boolean;
  messages: unknown[];
  postMessage: (message: unknown) => void;
  close: () => void;
};

function fakeChannel(): FakeChannel {
  return { onmessage: null, closed: false, messages: [], postMessage(message) { this.messages.push(message); }, close() { this.closed = true; } };
}

function fakeBrowser(popup: { closed: boolean } | null) {
  const opened: Array<[string, string | undefined, string | undefined]> = [];
  let intervalHandler: (() => void) | undefined;
  return {
    open: vi.fn((url: string, target?: string, features?: string) => { opened.push([url, target, features]); return popup; }),
    opened,
    confirm: vi.fn(() => true),
    location: { assign: vi.fn() },
    setInterval: vi.fn((handler: () => void) => { intervalHandler = handler; return 1; }),
    fireInterval: () => intervalHandler?.(),
    clearInterval: vi.fn(),
  };
}

describe("Google popup ticket handoff", () => {
  it("creates a 128-bit channel and accepts exactly one valid ticket", () => {
    const channelName = createGoogleChannelName();
    expect(channelName).toMatch(/^zcg_[A-Za-z0-9_-]{22}$/);
    const channel = fakeChannel();
    const browser = fakeBrowser({ closed: false });
    const onTicket = vi.fn();
    const cleanup = openGoogleSignInPopup({
      returnTo: "/join/invite-id",
      invitePending: true,
      onTicket,
      browser,
      createChannel: () => channel,
      createChannelName: () => channelName,
    });
    expect(browser.open).toHaveBeenCalledOnce();
    const openedUrl = new URL(browser.opened[0]?.[0] ?? "");
    expect(openedUrl.searchParams.get("channel")).toBe(channelName);
    expect(openedUrl.searchParams.get("returnTo")).toBe("/join/invite-id");

    const deliver = channel.onmessage;
    deliver?.({ data: { ticket: "not-a-ticket" } } as MessageEvent<unknown>);
    deliver?.({ data: "malformed" } as MessageEvent<unknown>);
    expect(onTicket).not.toHaveBeenCalled();
    const ticket = "A".repeat(43);
    deliver?.({ data: ticket } as MessageEvent<unknown>);
    deliver?.({ data: "B".repeat(43) } as MessageEvent<unknown>);
    expect(onTicket).toHaveBeenCalledExactlyOnceWith(ticket);
    expect(channel.closed).toBe(true);
    cleanup();
  });

  it("normalizes unsafe Google return paths", () => {
    for (const returnTo of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      expect(new URL(googleStartUrl(returnTo)).searchParams.get("returnTo")).toBe("/workspaces");
    }
  });

  it("falls back to same-tab navigation when a popup is blocked and warns for invites", () => {
    const channel = fakeChannel();
    const browser = fakeBrowser(null);
    openGoogleSignInPopup({
      returnTo: "/join/invite-id",
      invitePending: true,
      onTicket: vi.fn(),
      browser,
      createChannel: () => channel,
      createChannelName: () => "zcg_AAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(browser.confirm).toHaveBeenCalledExactlyOnceWith(GOOGLE_INVITE_REDIRECT_WARNING);
    const fallback = new URL(browser.location.assign.mock.calls[0]?.[0] ?? "");
    expect(fallback.searchParams.get("returnTo")).toBe("/");
    expect(fallback.searchParams.has("channel")).toBe(false);
    expect(channel.closed).toBe(true);
  });

  it("falls back without an invite warning when the popup is blocked", () => {
    const browser = fakeBrowser(null);
    openGoogleSignInPopup({
      returnTo: "/workspaces",
      invitePending: false,
      onTicket: vi.fn(),
      browser,
      createChannel: () => fakeChannel(),
      createChannelName: () => "zcg_AAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(browser.confirm).not.toHaveBeenCalled();
    expect(new URL(browser.location.assign.mock.calls[0]?.[0] ?? "").searchParams.get("returnTo")).toBe("/workspaces");
  });

  it("restarts in the same tab when a closed popup delivered no ticket", () => {
    const popup = { closed: false };
    const channel = fakeChannel();
    const browser = fakeBrowser(popup);
    openGoogleSignInPopup({
      returnTo: "/join/invite-id",
      invitePending: true,
      onTicket: vi.fn(),
      browser,
      createChannel: () => channel,
      createChannelName: () => "zcg_AAAAAAAAAAAAAAAAAAAAAA",
    });
    popup.closed = true;
    browser.fireInterval();
    expect(browser.confirm).toHaveBeenCalledExactlyOnceWith(GOOGLE_INVITE_REDIRECT_WARNING);
    expect(new URL(browser.location.assign.mock.calls[0]?.[0] ?? "").searchParams.get("returnTo")).toBe("/");
    expect(channel.closed).toBe(true);
  });

  it("keeps invite fragments out of URL, storage, and logs when captured", async () => {
    const { captureInviteSecret } = await import("../workspaces/inviteFragment");
    const secret = "invite-secret-value";
    const location = { pathname: "/join/id", search: "", hash: `#${secret}` };
    const history = { replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => { location.hash = ""; expect(url).toBe("/join/id"); }) };
    const localStorageMock = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() };
    const sessionStorageMock = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() };
    vi.stubGlobal("localStorage", localStorageMock);
    vi.stubGlobal("sessionStorage", sessionStorageMock);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect(captureInviteSecret(location, history)).toBe(secret);
    expect(location.hash).toBe("");
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
    expect(sessionStorageMock.setItem).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(" ")).not.toContain(secret);
    log.mockRestore();
    vi.unstubAllGlobals();
  });
});
