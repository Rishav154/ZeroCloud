export type GoogleCallbackLocation = { pathname: string; search: string; hash: string };
export type GoogleCallbackHistory = { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void };
export type GoogleCallbackFragment = { ticket: string | null; channelName: string | null; error: string | null };

export function readAndClearGoogleFragment(location: GoogleCallbackLocation, history: GoogleCallbackHistory): GoogleCallbackFragment {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const result = {
    ticket: fragment.get("ticket"),
    channelName: fragment.get("channel"),
    error: fragment.get("error"),
  };
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  return result;
}
