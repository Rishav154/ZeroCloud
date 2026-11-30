export type InviteLocation = { hash: string; pathname: string; search: string };
export type InviteHistory = { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void };

export function captureInviteSecret(location: InviteLocation, history: InviteHistory): string | null {
  const secret = location.hash.slice(1);
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  return secret || null;
}
