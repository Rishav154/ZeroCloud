let failedAttempts = 0;
let blockedUntil = 0;

export function isRestoreThrottled(now = Date.now()): boolean {
  if (blockedUntil !== 0 && now >= blockedUntil) blockedUntil = 0;
  return now < blockedUntil;
}

export function recordRestoreFailure(now = Date.now()): boolean {
  if (isRestoreThrottled(now)) return true;
  failedAttempts += 1;
  if (failedAttempts < 5) return false;
  failedAttempts = 0;
  blockedUntil = now + 30_000;
  return true;
}

export function resetRestoreThrottle(): void {
  failedAttempts = 0;
  blockedUntil = 0;
}
