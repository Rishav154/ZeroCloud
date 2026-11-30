import { ApiError } from "./api";

const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
const ticketPattern = /^[A-Za-z0-9_-]{43}$/;
const channelPattern = /^zcg_[A-Za-z0-9_-]{22}$/;
const INVITE_REDIRECT_WARNING = "Signing in with Google will leave this page. Your invite link will need to be opened again.";

export function isSafeGoogleReturnTo(value: string | null | undefined): value is string {
  return Boolean(value && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") && !value.includes("\\"));
}

export function googleStartUrl(returnTo: string, channelName?: string): string {
  const url = new URL(`${apiBase}/auth/google/start`);
  url.searchParams.set("returnTo", isSafeGoogleReturnTo(returnTo) ? returnTo : "/workspaces");
  if (channelName) url.searchParams.set("channel", channelName);
  return url.toString();
}

export function createGoogleChannelName(): string {
  const random = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const value of random) binary += String.fromCharCode(value);
  return `zcg_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

type PopupChannel = {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage: (message: unknown) => void;
  close: () => void;
};

type PopupWindow = {
  closed: boolean;
};

type PopupBrowser = {
  open: (url: string, target?: string, features?: string) => PopupWindow | null;
  confirm: (message: string) => boolean;
  location: { assign: (url: string) => void };
  setInterval: (handler: () => void, timeout: number) => number;
  clearInterval: (id: number) => void;
};

export type GooglePopupOptions = {
  returnTo: string;
  invitePending: boolean;
  onTicket: (ticket: string) => void;
  browser?: PopupBrowser;
  createChannel?: (name: string) => PopupChannel;
  createChannelName?: () => string;
};

export function openGoogleSignInPopup(options: GooglePopupOptions): () => void {
  const browser = options.browser ?? window;
  const channelName = (options.createChannelName ?? createGoogleChannelName)();
  if (!channelPattern.test(channelName)) throw new ApiError("Could not start Google sign-in", "INVALID_CHANNEL", 0);
  let channel: PopupChannel | null = null;
  try {
    channel = (options.createChannel ?? ((name) => new BroadcastChannel(name)))(channelName);
  } catch {
    channel = null;
  }

  let accepted = false;
  let timer: number | null = null;
  const closeChannel = (): void => {
    if (timer !== null) browser.clearInterval(timer);
    timer = null;
    channel?.close();
    channel = null;
  };
  const fallbackToSameTab = (): void => {
    closeChannel();
    const confirmed = !options.invitePending || browser.confirm(INVITE_REDIRECT_WARNING);
    if (confirmed) {
      const fallbackReturnTo = options.invitePending ? "/" : options.returnTo;
      browser.location.assign(googleStartUrl(fallbackReturnTo));
    }
  };

  if (channel) {
    channel.onmessage = (event) => {
      if (accepted || typeof event.data !== "string" || !ticketPattern.test(event.data)) return;
      accepted = true;
      const ticket = event.data;
      closeChannel();
      options.onTicket(ticket);
    };
  }

  let popup: PopupWindow | null = null;
  if (channel) {
    try {
      popup = browser.open(googleStartUrl(options.returnTo, channelName), "_blank", "popup,width=520,height=720");
    } catch {
      popup = null;
    }
  }

  if (!popup) {
    fallbackToSameTab();
    return () => undefined;
  }

  timer = browser.setInterval(() => {
    // The popup closes itself after callback. If no ticket arrived, the channel
    // may be unavailable across these browsing contexts; restart in this tab.
    if (popup?.closed && !accepted) fallbackToSameTab();
  }, 500);
  return closeChannel;
}

export const GOOGLE_INVITE_REDIRECT_WARNING = INVITE_REDIRECT_WARNING;
