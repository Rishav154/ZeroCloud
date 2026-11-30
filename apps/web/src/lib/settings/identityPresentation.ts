export function groupFingerprint(fingerprint: string): string {
  return fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;
}

export function matchesTypedDisplayName(typed: string, displayName: string): boolean {
  return typed.trim() === displayName;
}
