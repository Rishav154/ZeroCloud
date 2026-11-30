import pino, { type LoggerOptions } from "pino";
import { createRequire } from "node:module";
import type { HttpLogger, Options } from "pino-http";
import type { Request, Response } from "express";
import type { Writable } from "node:stream";
import { randomUUID } from "node:crypto";

export const sensitiveLogPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "request.headers.authorization",
  "request.headers.cookie",
  "request.body.password",
  "request.body.authSecret",
  "request.body.oldAuthSecret",
  "request.body.newAuthSecret",
  "request.body.backup",
  "request.body.blob",
  "request.body.newBackup",
  "request.body.token",
  "request.body.ticket",
  "request.body.code",
  "request.body.roomCode",
  "request.body.room_code",
  "request.body.state",
  "request.body.id_token",
  "request.body.access_token",
  "request.body.client_secret",
  "request.body.clientSecret",
  "request.body.nonce",
  "request.body.code_verifier",
  "request.body.wrappedKey",
  "request.body.sealed",
  "request.body.secret",
  "request.body.nameSealed",
  "authorization",
  "password",
  "authSecret",
  "oldAuthSecret",
  "newAuthSecret",
  "backup",
  "blob",
  "newBackup",
  "token",
  "ticket",
  "code",
  "roomCode",
  "room_code",
  "state",
  "id_token",
  "access_token",
  "client_secret",
  "clientSecret",
  "nonce",
  "code_verifier",
  "wrappedKey",
  "sealed",
  "secret",
  "nameSealed",
] as const;

export function createLogger(destination?: Writable) {
  const options: LoggerOptions = {
    level: process.env.NODE_ENV === "production" ? "info" : "debug",
    redact: { paths: [...sensitiveLogPaths], censor: "[REDACTED]" },
  };
  return pino(options, destination);
}

export const logger = createLogger();

export function sanitizeRequestUrl(url: string): string {
  return url.split("?", 1)[0] ?? "/";
}

const require = createRequire(import.meta.url);
type PinoHttpFactory = (options: Options<Request, Response>) => HttpLogger<Request, Response>;
const pinoHttp = require("pino-http") as unknown as PinoHttpFactory;

export const httpLogger = pinoHttp({
  logger,
  serializers: {
    req: (request) => {
      const serialized = pino.stdSerializers.req(request);
      if (typeof serialized.url === "string") serialized.url = sanitizeRequestUrl(serialized.url);
      return serialized;
    },
  },
  genReqId: (_request, response) => {
    const requestId = randomUUID();
    response.setHeader("x-request-id", requestId);
    return requestId;
  },
  customLogLevel: (_request, response, error) => {
    if (error || response.statusCode >= 500) return "error";
    if (response.statusCode >= 400) return "warn";
    return "info";
  },
});
