import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const GOOGLE_FLOW_COOKIE = "zerocloud_google_flow";
export const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_ENDPOINT = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const GOOGLE_CHANNEL_PATTERN = /^zcg_[A-Za-z0-9_-]{22}$/;

export type GoogleFlow = {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  channelName: string | null;
  expiresAt: number;
};

export function isSafeReturnTo(value: string | null | undefined): value is string {
  return Boolean(
    value && value.startsWith("/") && !value.startsWith("//") &&
    !value.startsWith("/\\") && !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/.test(value),
  );
}

export function createGoogleFlow(
  returnTo: string | null | undefined,
  channelName: string | null | undefined,
  now = Date.now(),
): GoogleFlow {
  if (channelName && !GOOGLE_CHANNEL_PATTERN.test(channelName)) {
    throw new Error("Google sign-in channel is invalid");
  }
  return {
    state: randomBytes(32).toString("base64url"),
    nonce: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(32).toString("base64url"),
    returnTo: isSafeReturnTo(returnTo) ? returnTo : "/workspaces",
    channelName: channelName ?? null,
    expiresAt: Math.floor(now / 1000) + 600,
  };
}

export function googleCodeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function signGoogleFlowCookie(flow: GoogleFlow, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(flow)).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`zerocloud/google-oauth-flow/v1.${encoded}`)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyGoogleFlowCookie(value: string | undefined, secret: string, now = Date.now()): GoogleFlow | null {
  if (!value) return null;
  const [encoded, signature, ...extra] = value.split(".");
  if (!encoded || !signature || extra.length) return null;
  const expected = createHmac("sha256", secret)
    .update(`zerocloud/google-oauth-flow/v1.${encoded}`)
    .digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const flow = parsed as Partial<GoogleFlow>;
    if (
      typeof flow.state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(flow.state) ||
      typeof flow.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(flow.nonce) ||
      typeof flow.codeVerifier !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(flow.codeVerifier) ||
      typeof flow.returnTo !== "string" || !isSafeReturnTo(flow.returnTo) ||
      !(flow.channelName === null || (typeof flow.channelName === "string" && GOOGLE_CHANNEL_PATTERN.test(flow.channelName))) ||
      typeof flow.expiresAt !== "number" || !Number.isInteger(flow.expiresAt) || flow.expiresAt <= Math.floor(now / 1000)
    ) return null;
    return flow as GoogleFlow;
  } catch {
    return null;
  }
}

export function readCookie(requestCookieHeader: string | undefined, name: string): string | undefined {
  for (const cookie of requestCookieHeader?.split(";") ?? []) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(cookie.slice(separator + 1).trim()); }
    catch { return undefined; }
  }
  return undefined;
}

export function serializeGoogleFlowCookie(value: string, secure: boolean): string {
  return `${GOOGLE_FLOW_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth/google; Max-Age=600; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function clearGoogleFlowCookie(secure: boolean): string {
  return `${GOOGLE_FLOW_COOKIE}=; Path=/api/auth/google; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
