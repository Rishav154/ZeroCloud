export type PreflightState = "checking" | "green" | "red" | "amber";

export const MAX_CHECK_ATTEMPTS = 3;

export function classifyRequestFailure(input: {
  corsProbeResolved: boolean;
  websocketReachable: boolean;
  timedOut?: boolean;
  httpStatus?: number;
}): string {
  if (input.httpStatus !== undefined) return `Signal API returned HTTP ${input.httpStatus}`;
  if (input.timedOut) return "Signal API request timed out";
  if (input.corsProbeResolved) return "Blocked by CORS (check ALLOWED_ORIGIN and WEB_ORIGIN on the server)";
  if (input.websocketReachable) return "Request blocked in this browser (content blocker or extension). The server is reachable over WebSocket. Try a private window or turn off Shields for this site";
  return "Server unreachable (network or sleeping)";
}

export function statusLabel(status: PreflightState): string {
  return status === "green" ? "OK" : status === "red" ? "FAIL" : "CHECK";
}

export function statusClass(status: PreflightState): string {
  if (status === "green") return "border-emerald-300 bg-emerald-400 ring-emerald-400/30";
  if (status === "red") return "border-rose-300 bg-rose-400 ring-rose-400/30";
  if (status === "amber") return "border-amber-300 bg-amber-400 ring-amber-400/30";
  return "border-zinc-300 bg-zinc-500 ring-zinc-400/30 animate-pulse";
}
