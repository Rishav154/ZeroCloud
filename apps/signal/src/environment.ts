import { z } from "zod";

const url = z.string().url();

export const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: url,
  DIRECT_DATABASE_URL: url.optional(),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  ALLOWED_ORIGIN: url,
  WEB_ORIGIN: url,
  JWT_SECRET: z.string().min(32),
  NEARBY_SECRET: z.string().min(32),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  NEARBY_MAX_SOCKETS: z.coerce.number().int().min(1).max(100_000).default(2000),
  NEARBY_MAX_PAYLOAD_BYTES: z.coerce.number().int().min(1024).max(32_768).default(32_768),
  NEARBY_MAX_SOCKETS_PER_IP: z.coerce.number().int().min(1).max(1000).default(10),
  NEARBY_NEW_CONNECTIONS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(20),
  NEARBY_GROUP_CAP: z.coerce.number().int().min(1).max(1000).default(30),
  NEARBY_ENABLES_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(6),
  NEARBY_SIGNALS_PER_MINUTE: z.coerce.number().int().min(1).max(10000).default(120),
  NEARBY_ENABLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  ICE_MODE: z.enum(["provider", "static", "disabled"]).default("disabled"),
  ICE_STUN_URLS: z.string().default("stun:stun.l.google.com:19302"),
  CLOUDFLARE_TURN_KEY_ID: z.string().min(1).optional(),
  CLOUDFLARE_TURN_API_TOKEN: z.string().min(1).optional(),
  TURN_URLS: z.string().default(""),
  TURN_USERNAME: z.string().optional(),
  TURN_CREDENTIAL: z.string().optional(),
  NEARBY_ALLOW_STATIC_TURN: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  NEARBY_TURN_DAILY_ISSUES: z.coerce.number().int().min(1).max(100_000).default(500),
  BUILD_SHA: z.string().default("local"),
  BUILD_TIME: z.string().default("unknown"),
  TEST_DATABASE_URL: url.optional(),
  GOOGLE_AUTH_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_REDIRECT_URI: url.optional(),
}).superRefine((value, context) => {
  if (value.ICE_MODE === "provider" && (!value.CLOUDFLARE_TURN_KEY_ID || !value.CLOUDFLARE_TURN_API_TOKEN)) {
    context.addIssue({ code: "custom", path: ["CLOUDFLARE_TURN_KEY_ID"], message: "both Cloudflare TURN key settings are required when ICE_MODE=provider" });
  }
  if (value.ICE_MODE === "static" && (!value.TURN_URLS.split(",").some((url) => /^turns?:/.test(url.trim())) || !value.TURN_USERNAME || !value.TURN_CREDENTIAL)) {
    context.addIssue({ code: "custom", path: ["TURN_URLS"], message: "static TURN URLs, username, and credential are required when ICE_MODE=static" });
  }
  if (value.GOOGLE_AUTH_ENABLED) {
    for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"] as const) {
      if (!value[key]) context.addIssue({ code: "custom", path: [key], message: "is required when GOOGLE_AUTH_ENABLED=true" });
    }
    if (value.GOOGLE_REDIRECT_URI && value.NODE_ENV === "production" && new URL(value.GOOGLE_REDIRECT_URI).protocol !== "https:") {
      context.addIssue({ code: "custom", path: ["GOOGLE_REDIRECT_URI"], message: "must use HTTPS in production" });
    }
    if (value.GOOGLE_REDIRECT_URI && value.NODE_ENV !== "production") {
      const redirect = new URL(value.GOOGLE_REDIRECT_URI);
      if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname))) {
        context.addIssue({ code: "custom", path: ["GOOGLE_REDIRECT_URI"], message: "HTTP is allowed only for localhost outside production" });
      }
    }
  }
  if (value.NODE_ENV === "production") {
    if (!value.DIRECT_DATABASE_URL) {
      context.addIssue({ code: "custom", path: ["DIRECT_DATABASE_URL"], message: "is required in production for migrations" });
    }
    if (value.JWT_SECRET === "replace-this-with-a-random-secret-at-least-32-chars") {
      context.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "must not use the example placeholder" });
    }
    for (const key of ["ALLOWED_ORIGIN", "WEB_ORIGIN"] as const) {
      if (new URL(value[key]).protocol !== "https:") {
        context.addIssue({ code: "custom", path: [key], message: "must use HTTPS in production" });
      }
    }
    if (value.DATABASE_SSL !== "true") {
      context.addIssue({ code: "custom", path: ["DATABASE_SSL"], message: "must be true in production" });
    }
  } else {
    for (const key of ["ALLOWED_ORIGIN", "WEB_ORIGIN"] as const) {
      const parsed = new URL(value[key]);
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) {
        context.addIssue({ code: "custom", path: [key], message: "HTTP is allowed only for localhost outside production" });
      }
    }
  }
});

export type AppConfig = z.infer<typeof environmentSchema>;

export function parseEnvironment(environment: NodeJS.ProcessEnv): AppConfig & { DIRECT_DATABASE_URL: string } {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return { ...parsed.data, DIRECT_DATABASE_URL: parsed.data.DIRECT_DATABASE_URL ?? parsed.data.DATABASE_URL };
}
