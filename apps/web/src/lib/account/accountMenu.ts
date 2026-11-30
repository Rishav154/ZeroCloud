export function accountInitial(displayName: string | null | undefined): string {
  const initial = Array.from(displayName?.trim() ?? "")[0] ?? "";
  return initial && /^\p{L}$/u.test(initial) ? initial.toLocaleUpperCase() : "?";
}

export function shortFingerprint(fingerprint: string | null | undefined): string {
  const value = fingerprint?.toLowerCase() ?? "";
  if (!/^[a-f0-9]{12,}$/.test(value)) return "Unavailable";
  return `${value.slice(0, 4)} · ${value.slice(4, 8)} · ${value.slice(8, 12)}`;
}
