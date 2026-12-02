import { jwtVerify, SignJWT } from "jose";
import type { NextFunction, Request, Response } from "express";

const ISSUER = "zerocloud";

export type VerifiedSession = { userId: string; expiresAt: number; tokenVersion: number };

export async function createSessionToken(
  userId: string,
  secret: string,
  tokenVersion = 0,
): Promise<string> {
  return new SignJWT({ tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setSubject(userId)
    .setIssuedAt()
    .sign(new TextEncoder().encode(secret));
}

export async function verifySessionToken(
  token: string,
  secret: string,
): Promise<VerifiedSession> {
  const { payload } = await jwtVerify(
    token,
    new TextEncoder().encode(secret),
    { algorithms: ["HS256"], issuer: ISSUER },
  );
  if (typeof payload.sub !== "string" || (payload.exp !== undefined && typeof payload.exp !== "number")) {
    throw new Error("Invalid session token");
  }
  if (payload.tokenVersion !== undefined && (typeof payload.tokenVersion !== "number" || !Number.isInteger(payload.tokenVersion))) throw new Error("Invalid session token version");
  return {
    userId: payload.sub,
    // New sessions remain valid until their token version is revoked. Legacy
    // tokens still carry exp and are checked by jwtVerify above.
    expiresAt: typeof payload.exp === "number" ? payload.exp : Number.POSITIVE_INFINITY,
    tokenVersion: typeof payload.tokenVersion === "number" ? payload.tokenVersion : 0,
  };
}

export function requireSession(secret: string) {
  return async function sessionMiddleware(
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> {
    const authorization = request.header("authorization") ?? "";
    const match = /^Bearer ([^\s]+)$/.exec(authorization);
    if (!match?.[1]) {
      response.status(401).json({
        error: { code: "UNAUTHORIZED", message: "Authentication required" },
      });
      return;
    }
    let session: VerifiedSession;
    try {
      session = await verifySessionToken(match[1], secret);
    } catch {
      response.status(401).json({
        error: { code: "UNAUTHORIZED", message: "Invalid or expired session" },
      });
      return;
    }
    response.locals.authUserId = session.userId;
    response.locals.tokenVersion = session.tokenVersion;
    next();
  };
}
