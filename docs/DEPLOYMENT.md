# Production deployment

This guide deploys the web app to Vercel, the Express/WebSocket signal service to Render, and PostgreSQL to Neon. Vercel serves the browser UI, Render serves HTTPS and WSS plus the authenticated API, and Neon stores accounts and workspace metadata. Files remain in browser storage and are transferred peer to peer. `pg_dump` and `pg_restore` from PostgreSQL client tools must be available on the machine running the backup or restore command.

```mermaid
flowchart LR
  B[Browsers] -->|HTTPS| V[Vercel: apps/web]
  B -->|WSS signaling / HTTPS API| R[Render: apps/signal]
  B <-->|WebRTC DataChannel: DTLS| B
  R -->|pooled DATABASE_URL| N[(Neon PostgreSQL)]
  R -->|DIRECT_DATABASE_URL for startup migrations| N
  B -->|STUN/TURN requests| M[Configured ICE servers]
```

Neon is selected for managed PostgreSQL and provides separate pooled and direct connection strings. Use the pooled URL for the long-running app pool. Use the direct URL only for migrations, backup/restore, and other session-level operations. The migration runner opens one dedicated connection, obtains a session advisory lock, applies pending migrations, unlocks, and closes the connection before the HTTP server listens. Render's start command runs migrations during each instance startup; migrations are idempotent and serialized across instances.

## Environment variables

Set these under Render's environment settings. Values marked **secret** must be stored as encrypted secrets and must never be prefixed `NEXT_PUBLIC_`.

| Render variable | Secret? | Value / purpose |
| --- | --- | --- |
| `NODE_ENV` | No | `production` |
| `PORT` | No | `10000` (Render's web service port) |
| `DATABASE_URL` | **Yes** | Neon pooled connection string (`-pooler` host); application pool |
| `DIRECT_DATABASE_URL` | **Yes** | Neon direct connection string; startup migrations, backup, restore |
| `DATABASE_SSL` | No | `true`; TLS with certificate verification |
| `ALLOWED_ORIGIN` | No | Exact Vercel production origin, e.g. `https://zerocloud.example.com` |
| `WEB_ORIGIN` | No | Same public Vercel origin, used in invite links |
| `JWT_SECRET` | **Yes** | Random value of at least 32 characters; not the example placeholder |
| `NEARBY_SECRET` | **Yes** | Independent random server-only secret of at least 32 characters for nearby group HMACs |
| `TRUST_PROXY_HOPS` | No | Nonnegative integer, default `1`; selects the trusted X-Forwarded-For entry counting from the right; `0` uses the socket address |
| `DB_POOL_MAX` | No | Optional; default `10` |
| `DB_IDLE_TIMEOUT_MS` | No | Optional; default `30000` |
| `DB_CONNECTION_TIMEOUT_MS` | No | Optional; default `15000` |
| `GOOGLE_AUTH_ENABLED` | No | Optional; set `true` only after configuring the following values |
| `GOOGLE_CLIENT_ID` | No | OAuth web client ID, configured only on Signal |
| `GOOGLE_CLIENT_SECRET` | **Yes** | OAuth web client secret; never expose to Vercel or browsers |
| `GOOGLE_REDIRECT_URI` | No | Exact Signal callback URL; HTTPS in production |

Set these in Vercel project settings. Select monorepo root directory `apps/web`, enable inclusion of source files outside the root directory, and use pnpm 10. Vercel must be able to install the root workspace and build `packages/shared`.

Nearby grouping depends on the proxy chain seen by Render. Render and Cloudflare can each append or replace `X-Forwarded-For`; set `TRUST_PROXY_HOPS` to the count that selects the intended client address from the right, and never choose the spoofable leftmost entry. On local development, IPv4 and IPv6 loopback addresses normalize to the same group so separate browser profiles can discover each other on one machine. Verify deployment by enabling Nearby on two devices on the same WiFi and comparing the six-character group ID shown on `/nearby` and `/preflight`. Then compare a mobile-data device, which should normally get a different ID. If same-network IDs differ, adjust `TRUST_PROXY_HOPS` in Render and redeploy. Do not add raw forwarded addresses to application logs while diagnosing the chain; use the group-ID comparison.

Use install command `cd ../.. && pnpm install --frozen-lockfile` and build command `cd ../.. && pnpm --filter @zerocloud/shared build && pnpm --filter @zerocloud/web build`. The web package build checks the production WSS URL before invoking Next.js.

| Vercel variable | Secret? | Value / purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | No | `https://<render-service>.onrender.com/api` |
| `NEXT_PUBLIC_SIGNAL_URL` | No | `wss://<render-service>.onrender.com/ws`; production build rejects any non-`wss:` URL |
| `NEXT_PUBLIC_WEB_ORIGIN` | No | Public Vercel origin used to form invite links |
| `NEXT_PUBLIC_STUN_URLS` | No | Comma-separated browser-visible STUN URLs |
| `NEXT_PUBLIC_ICE_URLS` | No | ICE server URL hosts allowed by CSP; set hosts used by the signal service issuer |
| `ICE_MODE` | No | `disabled`, `static`, or `provider`; defaults to STUN only |
| `ICE_STUN_URLS` | No | Signal service STUN URLs |
| `NEXT_PUBLIC_FORCE_RELAY` | No | Optional development/debug flag, normally `false` |
| `NEXT_PUBLIC_FORCE_P256` | No | Optional compatibility/debug flag, normally `false` |
| `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED` | No | `true` to render the Google button; contains no credential |

`NEXT_PUBLIC_*` values are shipped to browsers. Never put database URLs, JWT secrets, static TURN credentials, or provider API secrets in them. A previously configured TURN credential was public in the browser bundle; rotate it in the provider dashboard before deploying this version. Static TURN settings and provider API credentials belong only in the signal service environment.

Configure these on the signal service, never in the web deployment:

| Signal service variable | Purpose |
| --- | --- |
| `ICE_MODE` | `disabled`, `static`, or `provider`; defaults to STUN only |
| `ICE_STUN_URLS` | STUN URLs returned by the signal API |
| `CLOUDFLARE_TURN_KEY_ID` | Cloudflare Realtime TURN key ID for provider mode |
| `CLOUDFLARE_TURN_API_TOKEN` | Server-side API token for short-lived credentials |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Private static ICE settings when using static mode |
| `NEARBY_ALLOW_STATIC_TURN` | Enables static TURN for anonymous rooms; defaults to false |
| `NEARBY_TURN_DAILY_ISSUES` | Anonymous TURN issuance cap per server per UTC day; defaults to 500 |

## Google OAuth setup

Create an OAuth client of type **Web application** in Google Cloud Console and configure the consent screen for the application. The app uses top-level navigation and a server-side code exchange; it does not load Google JavaScript or use a browser client secret. Add these exact authorized redirect URIs to the OAuth client:

| Environment | Authorized redirect URI |
| --- | --- |
| Local | `http://localhost:4000/api/auth/google/callback` |
| Production | `https://<render-service>.onrender.com/api/auth/google/callback` |

For local development, set `GOOGLE_AUTH_ENABLED=true`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=http://localhost:4000/api/auth/google/callback` in the Signal environment. The Vercel build gets only `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED=true`. For production, set the same four Signal variables in Render, use the exact HTTPS callback URI above, and set the Vercel public flag to `true`. Keep `GOOGLE_CLIENT_SECRET` exclusively in Render's encrypted environment. Turning Google auth off requires `GOOGLE_AUTH_ENABLED=false`; the public button flag should also be false.

`GOOGLE_REDIRECT_URI` is validated at startup when Google auth is enabled. `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and the redirect URI are optional when disabled. The flow cookie is HttpOnly, SameSite=Lax, scoped to `/api/auth/google`, signed with a domain-separated HMAC input under `JWT_SECRET`, and expires after ten minutes. The exchanged ticket is random, stored only as a SHA-256 hash, expires after five minutes, and is consumed atomically once. Callback query strings are omitted from request logs. Migration `005_google_oauth.sql` preserves existing accounts as password accounts and adds the Google subject and ticket storage.

## Ordered deploy checklist

1. Create a GitHub repository and push the project. Enable Actions; confirm the `CI` workflow passes on the deployment branch.
2. Create a Neon project and database. Copy both the pooled URL (for `DATABASE_URL`) and direct URL (for `DIRECT_DATABASE_URL`) into a secure password manager.
3. Create a Render Blueprint from the repository and review `render.yaml`. Enter `JWT_SECRET`, `NEARBY_SECRET`, database values as secret environment variables and set the web origin values after Vercel deployment. Render starts the service with migrations before it begins listening; `/health` is its health check.
4. Create a Vercel project from the same repository with root directory `apps/web`. Enable workspace files outside the root directory. Set the public API, WSS, web-origin, STUN, and optional TURN variables above, then deploy.
5. Copy the final Vercel origin into Render's `ALLOWED_ORIGIN` and `WEB_ORIGIN`, save, and redeploy Render. Check Render `/health`; `db` must be `up` and status `ok`.
6. Open `https://<web-origin>/preflight` on a laptop and a phone. Check secure context, signaling, database status, ICE candidate types, and build IDs. Then run the two-account invite, secure handshake, and file-sync demo over WiFi and mobile data.
7. If you use an external uptime monitor, configure it to request `https://<render-service>.onrender.com/health` every five minutes. Monitoring reduces cold starts but consumes instance time; check the host's current free-tier instance-hour limits before enabling an uptime monitor. See [Render pricing](https://render.com/pricing) for current terms; do not assume a fixed free allowance.
8. Configure DNS only if using a custom domain: add the DNS records shown in Vercel for the web domain, and use the Render-provided hostname for API/WSS unless you also configure a custom Render domain. HTTPS certificates are provisioned by the hosting providers.

## Migrations and operations

Migrations are forward-only. Add a new numbered SQL migration; do not edit a migration already applied to production. Back up before deploying a schema migration. If a release fails, redeploy the previous application commit. If the new schema is backward-compatible, the old app can use it; destructive schema changes require a later migration after the rollback window. Never manually delete migration records to force a rerun.

Migration `003_invite_list_order_index.sql` adds `invites_pending_by_workspace_created` on `(workspace_id, created_at DESC)` with the pending-invite predicate. It serves the owner pending-invite query that filters by workspace and orders newest first. Existing indexes continue to serve these query paths: unique `users(email)` and `users(fingerprint)` support login and identity-conflict lookups; `workspace_members` primary key `(workspace_id, user_id)` supports membership checks and workspace member directories; `workspace_members_by_user(user_id, workspace_id)` supports the caller's workspace list; `workspaces_by_owner(owner_id, created_at DESC)` supports owner workspace lookups; `workspace_keys` primary key `(workspace_id, user_id, key_version)` serves per-member key retrieval, and `workspace_keys_by_user(user_id, workspace_id, key_version)` supports reverse member-key lookup; `invites_pending_by_workspace(workspace_id, expires_at)` supports pending/expiry filtering; `invites_by_creator(created_by, workspace_id)` supports creator scoped invite queries. UUID primary keys serve direct workspace and invite ID lookups.

The app opens a dedicated direct connection for startup migrations and uses `DATABASE_URL` for normal queries. Startup waits for the database for up to about 15 seconds with backoff. Health probes return `db: "waking"` with HTTP 200 while a slow database is within the wake window and `db: "down"` with HTTP 503 after it remains unavailable. The web UI displays a waking message when health or WebSocket connection takes longer than three seconds and retries automatically.

Create a custom-format dump with `pnpm db:backup`; it is saved under `backups/` (gitignored). Restore requires the exact typed confirmation `RESTORE`:

```sh
pnpm db:backup
pnpm db:restore -- backups/zerocloud-<timestamp>.dump
```

For a recovery drill, restore into a scratch database URL by temporarily setting `DIRECT_DATABASE_URL` to that scratch database, then check the app's migrations and representative account/workspace reads before treating the dump as usable. Keep backup files and database credentials out of git and public storage.

## CSP and security behavior

The Next.js proxy generates a fresh nonce per request. CSP `connect-src` is constructed from the configured API origin, signaling origin (both HTTPS and WSS), and configured STUN/TURN hosts. Keep the public STUN/TURN URLs aligned with hosts the deployed browser may contact. The nonce-based policy avoids `unsafe-inline` for scripts. Development alone permits `unsafe-eval` for the dev runtime. Nonces require dynamically rendered pages; this is acceptable for this app. Styles use self and nonce sources; if a component library introduces inline styles, verify the browser console before making a narrowly scoped change.

The API sends `Cache-Control: no-store`. HTTP errors return generic messages and include a request ID for server-side log correlation. Structured server logs redact authorization, raw passwords, derived auth secrets, identity backup objects and blobs, tokens, wrapped keys, and sealed payloads. WebSocket payloads are capped at 256 KiB; per-IP and per-user socket limits are enforced. The signal server checks the browser origin against `ALLOWED_ORIGIN`.

Migration `004_identity_recovery.sql` adds the account KDF work factor and token version and creates `identity_backups`. Existing accounts receive the default KDF count but have no encrypted backup; they cannot authenticate using the derived-secret scheme and must be recreated. New backups contain only AES-GCM ciphertext. Configure optional `RENDER_REGION` or `SERVER_REGION` to show a deployment region on `/api/status`; Render's own health check remains `/health`.

Password-derived identity recovery sends a 43-character derived secret instead of the raw password. Do not lower the 600,000 PBKDF2 iteration default based only on server timings; measure WebCrypto on representative phones as part of release verification. The encrypted identity backup is protected by the user's password strength. A database dump includes both its ciphertext and Argon2id password hashes, which permit offline password guessing. A malicious deployment serving modified browser JavaScript can capture passwords, and password loss currently has no reset or recovery-key path.

Nearby is opt-in and groups enabled devices by HMAC of the normalized public client IP; it is a same-public-IP feature, not LAN proximity detection. CGNAT, VPNs, and campus or office NAT can group strangers or split devices on one physical network. The signal service temporarily holds aliases, peer IDs, fingerprints, and group membership in memory and learns the connecting IP to derive the group; it does not persist nearby membership. Nearby peers see each other's chosen aliases and identity fingerprints, never account names or workspace membership. Verify fingerprints out of band when needed: a malicious signal server could list a fake peer, though the client checks the hello fingerprint against the server-listed fingerprint. Strangers can attempt connection handshakes; manual acceptance for files/invites, request limits, and blocking mitigate later spam.

## CI

The required quality job uses PostgreSQL 16 and runs frozen pnpm installation, typecheck, lint, tests, build, and the built-client secret scan. A separate audit job reports high/critical production advisories without blocking CI. The single Playwright smoke test runs in its own non-blocking job because headless WebRTC can be flaky; it registers two isolated browser contexts, creates/invites/joins a workspace, waits for a secure peer, and transfers a small file. If headless WebRTC proves flaky, use `pnpm e2e:smoke` locally and keep the documented CI job non-blocking; do not expand the browser suite.

No gitleaks-style action is configured. Before pushing, inspect staged files and run a secret scan locally; never stage `.env`, database dumps, or provider credential files.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| WebSocket fails behind proxy | Confirm the browser URL is `wss://`, Render routes `/ws`, the Vercel origin exactly matches `ALLOWED_ORIGIN`, and the service heartbeat is visible in logs. |
| Render deploy dropped my WebSocket | Render deployments replace running instances and close existing WebSockets. The browser should reconnect; rejoin the workspace if its page does not recover. See [Render WebSockets](https://render.com/docs/websocket). |
| CORS errors | Set `ALLOWED_ORIGIN` to the exact scheme and host of the deployed Vercel origin, without a trailing path; redeploy the signal service. |
| Signal API fails only in one browser | Content blockers such as Brave Shields may block the Render host before CORS applies. Compare `/api/status` and `/health` in a clean profile; try a private window or disable Shields for the site. If the preflight page reports CORS, check `ALLOWED_ORIGIN` and `WEB_ORIGIN`. |
| CSP violations | Inspect the console directive and add only the exact actual origin/ICE host through the corresponding environment variable. Do not add broad wildcards. |
| TURN relay not used | Check `relay` in `/preflight`, verify the configured TURN URL and browser-safe credentials, and confirm the TURN provider allows the configured host. A direct `srflx` candidate can work without TURN. |
| Neon first request slow | The first query after idle can wake the database. `/api/status` should temporarily return `db: "waking"` (HTTP 200); the preflight page remeasures once and reports the warm response. Render's health check remains `/health`. Check Neon status/connection limits if the database becomes `down`. |
| Database remains down | Verify pooled and direct URLs, SSL, Neon availability, and Render secrets. Check migration startup logs using the request-free generic error context; never paste credentials into an issue. |
| Invite says the secret is missing | Use the complete original invite URL including its `#` fragment. The fragment is removed immediately after the page reads it. |
