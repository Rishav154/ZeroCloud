# ZeroCloud

## Anonymous Nearby architecture and privacy

The root route is the anonymous Nearby screen. Opening it makes the browser visible; leaving the route or hiding/closing the tab sends a best-effort disable and closes the socket. The dedicated `/ws/nearby` endpoint is separate from authenticated `/ws` and imports no database, auth, or workspace handler. It stores groups and signaling state in memory only. No account is used to form a nearby identity. The nearby key is non-extractable and kept in its own IndexedDB store; aliases and block lists are local browser data. Clearing site data creates a new nearby identity.

The server sees the source IP for same-public-IP grouping and connection limits, but does not persist it or log it. Peers in the group can see each other's alias and SHA-256 public-key fingerprint, and can send connection requests and manual-accept file offers. Files and text are sealed between connected peers; text is displayed as plain text. Links never open automatically. The server validates public-key encoding and computes the listed fingerprint, but cannot prove private-key possession. The nearby handshake commits to each exact hello before revealing it; the resulting safety words help detect key substitution when both users compare them. A malicious server can still deny service or attempt an active relay attack. The words are meaningful only because of commit-then-reveal; four 11-bit words give an attacker a 2^-44 chance per attempt, and a failed attempt is visible as mismatching words.

Anonymous Nearby defaults: 32 KiB payloads, 10 concurrent sockets per IP, 20 new connections per IP per minute, 30 peers per group, 6 enable/disable events per socket per minute, 120 signals per socket per minute, 15 seconds to enable, and 2000 global sockets. `NEARBY_MAX_SOCKETS` changes the global cap. `TRUST_PROXY_HOPS` selects the trusted X-Forwarded-For entry counted from the right (`0` uses the socket address; default `1`). `ALLOWED_ORIGIN` is checked on upgrades; this deters casual browser abuse only and is not authentication. See [deployment verification](docs/NEARBY_VERIFICATION.md) for deployment checks and the load script.

| Signal environment variable | Default | Purpose |
| --- | ---: | --- |
| `NEARBY_SECRET` | required, at least 32 characters | Server-only HMAC secret for same-public-IP groups |
| `NEARBY_MAX_SOCKETS` | `2000` | Global anonymous socket cap; excess upgraded sockets close with code `4425` |
| `NEARBY_MAX_PAYLOAD_BYTES` | `32768` | WebSocket payload limit; configurable from 1024 through 32768 bytes |
| `NEARBY_MAX_SOCKETS_PER_IP` | `10` | Concurrent anonymous sockets from one derived IP |
| `NEARBY_NEW_CONNECTIONS_PER_MINUTE` | `20` | New anonymous WebSocket connections per derived IP |
| `NEARBY_GROUP_CAP` | `30` | Enabled peers in one same-IP group |
| `NEARBY_ENABLES_PER_MINUTE` | `6` | Nearby enable and disable messages per socket |
| `NEARBY_SIGNALS_PER_MINUTE` | `120` | Relayed WebRTC signaling messages per socket |
| `NEARBY_ENABLE_TIMEOUT_MS` | `15000` | Time allowed to send a valid `nearby-enable` after connecting |
| `TRUST_PROXY_HOPS` | `1` | Trusted `X-Forwarded-For` hop count; `0` uses the socket address |
| `ALLOWED_ORIGIN` | required | Exact browser Origin allowed to upgrade WebSockets |

ZeroCloud is a browser-based peer-to-peer collaboration project. Files and file metadata are encrypted in the browser before travelling directly over WebRTC DataChannels. PostgreSQL stores accounts and workspace metadata, including sealed workspace names and wrapped workspace keys; it never receives plaintext files, workspace names, workspace keys, invite secrets, or private identity keys.

## Requirements

- Node.js 20 or newer
- pnpm 10
- Docker Compose
- A modern browser with WebCrypto and WebRTC support

## Local setup

On a first setup, copy the example environment file and replace the local JWT secret with a fresh random value of at least 32 characters. If you already have a `.env`, merge the new entries instead of overwriting it.

```sh
cp .env.example .env
docker compose up -d
pnpm install
pnpm db:migrate
pnpm dev
```

Open <http://localhost:3000/register> to create an account. Registration creates a fresh identity and an encrypted backup protected by the account password. The identity is cached in IndexedDB; signing in on another browser restores it automatically. Several accounts can keep separate identities in one browser profile. Then create and open workspaces at <http://localhost:3000/workspaces>. The API and signalling server run on port `4000`.

The required local environment values are `DATABASE_URL`, `ALLOWED_ORIGIN`, `WEB_ORIGIN`, and `JWT_SECRET`. `DIRECT_DATABASE_URL` should point to the direct PostgreSQL connection and is used by migrations and backup/restore; locally it can equal `DATABASE_URL`. `JWT_SECRET` must be at least 32 characters. Set `NEXT_PUBLIC_WEB_ORIGIN` to the browser-visible equivalent of `WEB_ORIGIN` for invite URLs. The browser uses `NEXT_PUBLIC_API_URL` (defaults to `http://localhost:4000/api`). `TEST_DATABASE_URL` must point to the separate `zerocloud_test` database.

Google sign-in is optional. See [Google OAuth setup](docs/DEPLOYMENT.md#google-oauth-setup) before enabling it. Keep Google client credentials on the Signal service; only the boolean `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED` is configured on the web build.

The Postgres initialization script creates `zerocloud_test` when a new named volume is initialized. Existing volumes do not rerun initialization scripts; if needed, create the test DB once with:

```sh
docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" zerocloud_test'
```

## Accounts and identity recovery

The browser normalizes the password with NFKC and the email by trimming and lowercasing it. PBKDF2-HMAC-SHA-256 derives a 256-bit master key using the account salt below; HKDF separates the authentication secret from the identity-backup key. The server receives only the 43-character base64url authentication secret and hashes it with Argon2id. The raw password is not sent.

| Derived value | KDF | Use |
| --- | --- | --- |
| Master key | PBKDF2-HMAC-SHA-256; 600,000 iterations; salt `SHA-256("zerocloud/v1/kdf-salt" || normalizedEmail)` | Input key for HKDF |
| `authSecret` | HKDF-SHA-256, info `zerocloud/v1/auth`, 32 bytes | Sent to the server; stored only as an Argon2id hash |
| Backup key | HKDF-SHA-256, info `zerocloud/v1/identity-backup`, 32 bytes | Imported as non-extractable AES-GCM-256 key in the browser |

Registration derives these values, creates a fresh X25519 identity (P-256 fallback), seals its PKCS8 private key under the backup key, and reimports the key as non-extractable. The account, public identity, and ciphertext backup are created in one server transaction. The browser saves the identity only after that succeeds. Login calls `POST /api/auth/prelogin`, derives the secret using the account's stored iteration count, then calls `POST /api/auth/login`. If the fingerprint is already in IndexedDB it becomes active; otherwise the browser fetches `GET /api/identity-backup`, decrypts and verifies it, then restores the same fingerprint. Password changes decrypt and reseal the backup and atomically replace the secret hash and backup; old session tokens are rejected by `token_version`.

The IndexedDB identity store is keyed by fingerprint and has an active-account pointer. Upgrade from the earlier single identity slot moves its entry into the keyed store. Signing out clears only the pointer; **Sign out and remove my identity from this browser** removes only the current account's key. Nearby's anonymous device key remains separate. After login the browser requests persistent storage; browser policy may still decline it.

Security limits: backup confidentiality depends on password strength. A server breach exposes ciphertext and Argon2id hashes that can be attacked offline against the PBKDF2 derivation at the stored work factor. A malicious server that serves altered JavaScript could capture the password, as with other web applications. Forgetting the password means the identity cannot be recovered until a password reset flow exists. Restoring copies the same identity onto the new device; it does not create a per-device identity. Accounts created before this change cannot use the new password scheme and must be recreated; no legacy migration is provided. The server still does not prove private-key possession during registration; peers confirm key agreement through the Phase 4 handshake.

Sessions are HS256 JWTs with a 12-hour expiry and a token version. The browser keeps the token in memory and `sessionStorage` so a page reload preserves the session until the tab is closed or the token expires. JavaScript running through an XSS vulnerability can read a `sessionStorage` token.

## Google sign-in and encryption vault

Google proves the account identity through a server-side authorization-code flow with state, nonce, and PKCE. The Signal service verifies Google's signed ID token and identifies accounts by the stable `sub` claim. It stores no Google access or refresh token. A first sign-in lands on Nearby unless a safe `returnTo` was supplied. A new Google account starts with `vault: false`, no identity key, and no workspace access; Nearby remains available without vault setup. Password accounts continue to use the password-derived flow above.

```mermaid
sequenceDiagram
  participant B as Browser tab
  participant S as Signal service
  participant G as Google
  participant D as Database
  B->>S: GET /auth/google/start
  S-->>B: 302 Google + signed HttpOnly flow cookie
  B->>G: Authorization code + state
  G->>S: Callback code + state
  S->>G: Exchange code + PKCE verifier
  G-->>S: ID token
  S->>S: Verify signature, issuer, audience, expiry, nonce, verified email
  S->>D: Store SHA-256(ticket), identity claims, return path, 5-minute expiry
  S-->>B: Redirect to /auth/google#ticket=…
  B->>B: Clear fragment immediately
  B->>S: POST /auth/google/exchange {ticket}
  S->>D: Atomically consume ticket and create/find account
  S-->>B: ZeroCloud session + vault state
```

For invite sign-in, the same server flow runs in a separate window:

```mermaid
sequenceDiagram
  participant I as Invite tab
  participant P as OAuth popup
  participant S as Signal service
  I->>I: Keep invite secret in memory and create random 128-bit channel name
  I->>P: Open popup directly from click, with channel name
  P->>S: OAuth code flow
  S-->>P: Redirect with ticket and channel in fragment
  P->>P: Clear fragment, then post only ticket
  P-->>I: BroadcastChannel message: ticket only
  I->>S: POST ticket to exchange endpoint
  S-->>I: Session is created in invite tab
```

For an invite opened in another tab, the invite tab keeps its secret only in memory and opens the Google flow in a popup. The popup fragment contains the ticket and the random channel name; after clearing the fragment, it sends **only the ticket** over that per-attempt `BroadcastChannel`. The original tab consumes the ticket itself, so the session JWT is never broadcast. If a popup is blocked or closes without delivering the ticket, the same-tab fallback warns that the invite must be reopened. Reloading the invite page loses its fragment-held secret; the sender's invite remains available until expiry or revocation.

Google email collisions never link accounts: a Google sign-in matching a password account asks the user to sign in with the password. A Google account is matched only by `sub`; a changed verified email is saved only if it is unused. JWTs contain no `vault` claim. Login and `GET /api/me` return vault status, while every workspace API and authenticated workspace socket checks current database identity state.

### Google encryption vault

The first workspace create, workspace open, or invite redemption prompts a Google user to create a ZeroCloud password or restore an existing vault. The browser derives a backup key from NFKC-normalized password bytes with PBKDF2-HMAC-SHA-256, a random per-account 16-byte salt, and the stored iteration count (600,000 initially). HKDF with the identity-backup info string derives AES-GCM-256. The server receives only the public identity, KDF parameters, and encrypted PKCS#8 backup; the ZeroCloud password and backup key never appear in a request.

```mermaid
sequenceDiagram
  participant U as User
  participant B as Browser
  participant S as Signal API
  U->>B: First workspace action
  B-->>U: Create your ZeroCloud password
  Note over B: PBKDF2 + HKDF, generate identity and seal PKCS#8 locally
  B->>S: POST /api/auth/google/vault {publicKey, keyAlg, fingerprint, kdfSalt, kdfIterations, backup}
  Note over S: Atomic identity update + ciphertext backup insert
  S-->>B: vault:true + user identity metadata
  B->>B: Store non-extractable identity in IndexedDB
  B->>S: Continue workspace create or invite redemption
```

On a new device, the workspace gate asks for the ZeroCloud password, fetches `GET /api/identity-backup` and `GET /api/me`, then restores and verifies the same fingerprint before storing the identity. Five failed restores trigger a 30-second client throttle. `POST /api/auth/google/vault` rejects a second setup with 409 and commits the public identity and ciphertext backup in one database transaction. `GET /api/me` returns vault state and, for vault accounts, the salt, iteration count, and public key.

Threat model and limits: a compromised Google account can obtain a ZeroCloud session and account metadata. Before vault setup it holds no identity key or workspace access. After setup, Google alone still cannot decrypt the identity or workspace keys; an attacker with database access gets ciphertext and can attack it offline against the ZeroCloud password. A malicious server deployment that serves altered JavaScript could capture that password. There is no account linking, Google password change, or forgotten ZeroCloud-password recovery; losing that password means the identity and its workspaces cannot be recovered. A successful restore copies the same identity to the new device.

## Workspaces and key flow

Workspace IDs are generated in the browser. The browser creates a random AES-256-GCM workspace key, seals the workspace name, and wraps the raw workspace key for the creator's identity. The API receives only `name_sealed` and `wrapped_key`; the wrapped key is stored in `workspace_keys` for the owner's current key version. Workspace keys are unwrapped into memory when a workspace is opened and are not persisted in IndexedDB.

Workspace details and member directory data are returned only to members; a non-member receives 404. On creation, the client encrypts the workspace name, creates the random workspace key and self-wraps it for the owner before the API stores those ciphertexts. On invite, the owner creates a fresh 32-byte secret and invite UUID, derives an invite key with HKDF, and seals the workspace key. The link is `/join/<inviteId>#<base64url-secret>`; its secret fragment is removed from the address bar after the invite page reads it. The invitee decrypts the workspace key in their browser, wraps it for their own identity, and posts only that wrapped key. The server locks the invite row and atomically adds the member, stores their wrapped key, and marks the invite used. The secret and plaintext key never reach the server. Owners can create editor/viewer invites with 1-hour, 24-hour, or 7-day expiry, list pending invites, and revoke them.

Run migrations with `pnpm db:migrate`. Numbered SQL files under `apps/signal/migrations` are applied once and recorded in `schema_migrations`; the runner uses parameterized queries for all dynamic values.

## REST API

| Method   | Path                                    | Purpose                                                                          |
| -------- | --------------------------------------- | -------------------------------------------------------------------------------- |
| `POST`   | `/api/auth/prelogin`                    | Return the account KDF version and iteration count                               |
| `POST`   | `/api/auth/register`                    | Create an account and encrypted identity backup atomically                       |
| `POST`   | `/api/auth/login`                       | Verify derived credentials and return the registered identity metadata           |
| `GET`    | `/api/identity-backup`                  | Return the authenticated caller's encrypted identity backup                      |
| `POST`   | `/api/auth/change-password`             | Replace credentials and encrypted backup; invalidate older sessions              |
| `GET`    | `/api/me`                               | Return the authenticated account, nullable identity, and current vault state     |
| `POST`   | `/api/auth/google/vault`                | Atomically create a Google account's public identity and encrypted backup        |
| `GET`    | `/api/auth/google/start`                | Start Google authorization-code flow with state, nonce, and PKCE                 |
| `GET`    | `/api/auth/google/callback`             | Verify Google response and issue a one-time ticket                               |
| `POST`   | `/api/auth/google/exchange`             | Atomically consume a one-time ticket and return a ZeroCloud session              |
| `POST`   | `/api/workspaces`                       | Create a workspace, owner membership, and self-wrapped key in one transaction    |
| `GET`    | `/api/workspaces`                       | List the caller's workspaces with role and sealed names                          |
| `GET`    | `/api/workspaces/:id`                   | Return a member's wrapped key, current version, and member directory             |
| `POST`   | `/api/workspaces/:id/invites`           | Create a sealed single-use editor/viewer invite (owner only)                     |
| `GET`    | `/api/workspaces/:id/invites`           | List pending invites (owner only)                                                |
| `DELETE` | `/api/workspaces/:id/invites/:inviteId` | Revoke a pending invite (owner only)                                             |
| `GET`    | `/api/invites/:inviteId`                | Return authenticated invite metadata and sealed workspace key                    |
| `POST`   | `/api/invites/:inviteId/accept`         | Atomically accept invite and store the caller's wrapped key                      |
| `PATCH`  | `/api/workspaces/:id/members/:userId`   | Change a member to editor or viewer (owner only)                                 |
| `DELETE` | `/api/workspaces/:id/members/:userId`   | Remove a member and delete wrapped keys (owner only)                             |

Request bodies and path parameters are validated with Zod. Responses use `{ "error": { "code": "...", "message": "..." } }`. Prelogin is rate limited to 30 requests/minute per IP; registration and login to 10/minute per IP; backup reads to 10/hour per account and 30/hour per IP; password changes to 5/hour per account. Helmet sets HTTP security headers, and CORS is restricted to `ALLOWED_ORIGIN`.

## Cryptographic design

| Primitive                         | Purpose                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| ECDH X25519, with P-256 fallback  | Persistent browser identity agreement                                                     |
| HKDF-SHA-256                      | Derive per-connection session keys from identity ECDH and both fresh nonces               |
| AES-256-GCM session key           | Seal file metadata and confirm the handshake                                              |
| AES-256-GCM fresh file key        | Encrypt each file chunk; chunk index and transfer context supply unique IV/AAD values     |
| SHA-256                           | Identity fingerprints and final plaintext file integrity check                            |
| ECDH + HKDF-SHA-256               | Derive a key-wrapping key from the wrapper and recipient identity keys                    |
| AES-256-GCM wrapped workspace key | Seal the 256-bit workspace key with workspace ID, version, and both fingerprints in AAD   |
| HKDF-SHA-256                      | Derive version-specific `ws-name` and `ws-sync` keys from each workspace key and version  |
| AES-256-GCM derived name key      | Seal the workspace name with `zerocloud/v1/ws-name`, workspace ID, and key version as AAD |
| AES-256-GCM derived sync key      | Prove current workspace-key possession and inner-seal sync data and sync-purpose file offers |
| HKDF-SHA-256 invite key           | Derive an invite-scoped sealing key from the URL-fragment secret and invite ID            |
| AES-256-GCM invite envelope       | Seal the workspace key for invite redemption, bound to workspace, invite, and key version |

Each DataChannel exchanges one hello containing an algorithm, public key, and fresh 32-byte random nonce. Both peers independently sort raw public keys and nonces bytewise, derive a symmetric HKDF salt, and exchange a direction-bound sealed ready message. Tabs sharing one browser profile can have the same identity and are marked **same identity as this device**.

Handshake state flow: workspace-authenticated → joined with peer directory → WebRTC offer/answer and ICE → DataChannel hello with nonce → compare hello fingerprint against the directory → derive the Phase 4 session key → exchange nonce/fingerprint-bound sealed `ready` messages → secure. A directory mismatch is marked identity mismatch and blocks chat/file handling for that peer. Failure to validate or confirm the handshake never reaches the secure state.

Workspace wrapping derives ECDH bits from the wrapper's private key and recipient's public key. Sorted, length-prefixed public keys feed the SHA-256 HKDF salt; the HKDF info is `zerocloud/v1/wrap`. The wrap envelope AAD binds the workspace ID, uint32 key version, wrapper fingerprint, and recipient fingerprint. Self-wrap is supported. A workspace key derives separate, non-extractable AES-GCM keys for name and sync use with HKDF-SHA-256, workspace UUID salt, and purpose/version-specific info. Names use AAD `zerocloud/v1/ws-name || rawWorkspaceUUID || uint32(keyVersion)`. Version-1 names written by the earlier raw-key scheme are read through a compatibility fallback and will be rewritten under the derived name key during the next rotation.

### Checkpoint A: workspace key rotation

The owner can rotate a workspace key or remove a member with a new key in one database transaction. Rotation replaces the sealed workspace name and inserts a wrapped new key for every current member, increments `current_key_version`, clears `needs_rotation`, and revokes pending invites. The member-removal route rejects requests without the full rotation payload; it removes that member's wraps and membership in the same transaction. Old key versions remain available to current members so they can still read earlier workspace content. The authenticated API exposes each member's wraps only to that member and the workspace's current version metadata only to workspace members.

Members can leave through `POST /workspaces/:id/leave`. Their membership and wraps are deleted, `needs_rotation` is set, and the owner receives a live rotation-needed event. The owner must rotate before new content is protected from the departed member's old key. Pending invites are accepted only while their key version remains current. The browser keeps imported workspace keys in a memory-only keyring; IndexedDB stores only TOFU pins of member public keys. A pin mismatch blocks rotation until an owner explicitly reviews and updates the pin after checking the fingerprint out of band. Rotation confirmation presents recipient fingerprints and asks the owner to confirm unverified recipients.

## Roles and authenticated signaling

Roles are `owner` (workspace creator), `editor` (send and receive), and `viewer` (receive only). Only owners can invite, change roles, or remove members. An authenticated WebSocket must send its JWT within five seconds and can join only a workspace where its user is a member. The workspace peer directory supplies identity fingerprints and roles; the joining peer creates offers to peers already listed, while existing peers answer. Hello fingerprints must match the directory before the Phase 4 encrypted ready handshake can mark a peer secure. Same-profile tabs may share an identity and are labelled accordingly. Members, roles, presence, kicks, and peer departures update over the workspace room in real time.

The sender UI disables file sending for viewers. Receivers automatically reject offers from a viewer or a peer with unknown role using `no write permission`. This is cooperative protection among honest clients; a modified client can bypass its own UI checks. The directory comes from the server, so out-of-band fingerprint verification remains important against a malicious server. The server sees the social graph: who belongs to which workspace and when members are online.

After removal or leave, old keys and files already received cannot be erased. Rotating the key protects new content from a removed member, but the server cannot make a departed device forget prior plaintext or keys.

Chat remains protected by WebRTC DTLS and the authenticated transport session only; it is not encrypted under the workspace key.

## Workspace peer and file-transfer testing

Open a workspace in two authenticated browser profiles, create an invite from the owner profile, and open the link in the second profile. The invite secret appears only after `#`, and the page strips it from the address bar after reading it. Join the workspace from each tab and test chat and direct file transfer. The invitation is single use and expires on its selected schedule; pending invites may be revoked. `NEXT_PUBLIC_STUN_URLS` configures public STUN discovery. TURN credentials are issued by the signal service through the authenticated `/api/ice-servers` endpoint and are never embedded in the browser bundle. The previous TURN credential was public in the web bundle; rotate it in the TURN provider dashboard before deploying this version.

`NEXT_PUBLIC_FORCE_P256=true` forces a P-256 identity. `NEXT_PUBLIC_DEBUG_WIRE=true` adds ciphertext prefixes and byte counts to the debug panel. `NEXT_PUBLIC_DEBUG_TAMPER=true` flips a bit in the third file chunk during development to exercise integrity failure.

## Workspace file library and peer sync (Phase 6)

Checkpoint A adds the **Files** workspace tab and stores each browser's local file library in IndexedDB. Entries are keyed by `[workspaceId, fileId]`; blobs are stored separately with their SHA-256 digest, and a per-workspace metadata record keeps the Lamport high-water mark. Uploads hash the file with browser WebCrypto before saving. Blob and entry writes share one transaction, so an aborted or quota-failed replacement leaves the previous committed file intact. Storage usage is estimated with the browser Storage API, with a warning at 80%.

Files are plaintext in local IndexedDB during this phase. This is a documented limitation; Phase 6 does not add encryption at rest. The library stores a separate local copy in each browser profile.

Writers (owners and editors) may upload, replace, keep both same-named files, and delete. Viewers can only download locally present files. Delete keeps a tombstone and removes the local blob. Tombstones count toward the 500-entry workspace limit and are not garbage-collected in this phase. File identity is the UUID `fileId`; a replace creates a newer entry for that ID, while Keep both creates another ID. If multiple live entries share a name, the UI adds their author display name for clarity.

Entry order is last-writer-wins by `(lamport, author)` in ascending lexicographic order; the greater tuple wins. Lamport values are workspace-local and a new local change uses one greater than the highest value seen. `modifiedAt` is display metadata and does not determine the winner. Concurrent changes to the same file ID can therefore silently overwrite the losing entry.

Each member keeps its own IndexedDB copy. On a secure, directory-authorized DataChannel, peers exchange manifests, compare entry versions, and request missing blobs directly from a peer that advertised the exact version. Deltas announce writer changes. The server is unchanged and receives no names, sizes, hashes, manifest entries, or file bytes.

Sync message payloads (inside the encrypted envelope):

| Message        | Payload                                                                 | Purpose                                                 |
| -------------- | ----------------------------------------------------------------------- | ------------------------------------------------------- |
| `manifest`     | `syncId`, fragment index/count, up to 12,000 plaintext bytes of entries | Exchange the full entry set on a secure peer connection |
| `delta`        | Up to 20 entries                                                        | Broadcast local writer changes to secure peers          |
| `pull-request` | `requestId`, `fileId`, expected SHA-256                                 | Request a particular local blob from a peer             |
| `pull-denied`  | `requestId`, `not-found`, `hash-mismatch`, or `forbidden`               | Explain why the requested blob cannot be sent           |

The DataChannel wire form is `{ type: "sync", header, sealed }`. The strict, cleartext header contains exactly `{ v: 1, messageType, workspaceId, syncId, partIndex, totalParts, seq, keyVersion }`. It contains no file names, hashes, sizes, file IDs, or entries. Header fields are validated before decryption; messages for another workspace are silently dropped. The receiver builds AES-GCM AAD from the received header and the sender/receiver fingerprints bound by the Phase 4 key-confirmed peer connection, in this order: `zerocloud/v1/sync || messageType || workspaceId || syncId || partIndex || totalParts || seq || keyVersion || senderFingerprint || receiverFingerprint`. Changing any authenticated value causes decryption to fail.

`seq` is a per-sender, per-connection counter beginning at 1. A message group increments it once; all fragments of one manifest share that sequence. Receivers reject any sequence at or below the highest accepted sequence, except distinct fragment indexes in that same manifest group. A new peer connection has a fresh Phase 4 session key and reset counters. Manifest assembly is keyed by peer connection and sync ID, bounded to 1 MB and 128 fragments, expires incomplete assemblies after 30 seconds, and discards an assembly if a part fails authentication. Wire messages including the header are capped at 16 KiB. The encrypted channel also uses WebRTC DTLS.

```mermaid
sequenceDiagram
    participant A as Peer A
    participant B as Peer B
    A->>B: sealed manifest fragments
    B->>A: sealed manifest fragments
    B->>B: compare (lamport, author), validate writer
    B->>A: sealed pull-request(fileId, sha256)
    A->>B: normal sealed file offer (purpose=sync, requestId)
    B->>A: file-accept
    A->>B: encrypted chunks and file-complete
    B->>B: verify SHA-256, commit blob and entry
    A-->>B: sealed delta after later local changes
```

The peer that advertised an entry is a candidate source. A requester will only auto-accept a `purpose: "sync"` transfer when its request ID, peer, expected size, and hash match an outstanding pull. Pulls queue at a maximum of two per peer and four total, retry up to three times with exponential backoff, and try another peer advertising the same hash when possible. The transfer itself remains the existing encrypted Phase 3/4 file-transfer path. Quick send remains a separate ad-hoc transfer. In development, `NEXT_PUBLIC_DEBUG_FORGE_VIEWER=true` adds a viewer-only control for sending a deliberately forged delta; authorized peers reject its viewer authorship.

Known Phase 6 limitations:

- Last-writer-wins may silently discard a concurrent edit; there is no conflict UI or file history.
- Entry authorship is not signed. A malicious workspace writer could forge another writer's fingerprint in metadata.
- Local IndexedDB blobs are plaintext at rest.
- Sync runs only while browser tabs are open; there is no background sync.
- Members retain files and keys they copied before removal; rotation protects only new content.
- The cleartext sync header (message type, workspace ID, fragment count/index and sequence) is visible only to the peer browser; sync messages do not pass through the signalling server. DataChannels are additionally protected by DTLS.
- The signalling server learns which members are online in each workspace, but never receives filenames, file sizes, hashes, manifests, or file contents.

To verify sync locally, open the same workspace in two authenticated browser profiles, join from both, wait until each peer shows `in sync`, then upload a file in **Files**. The other profile should show the file progressing from queued/pulling to synced; download it there and compare its digest with `sha256sum`. Close one profile, make a change in the other, then reopen and rejoin the first profile to verify manifest catch-up. The development-only random operations control runs for at most 60 seconds and the state hash appears in the peer debug panel.

## Phase 7 Checkpoint B: workspace-key-gated data plane

Each secure peer connection must prove possession of the current workspace sync key in both directions before sync, file transfer, or chat is enabled. A `ws-proof` message is inner-sealed with the version-specific workspace sync key and then outer-sealed with the Phase 4 session key. Its plaintext is a SHA-256 digest over the protocol label, independently sorted connection nonces, and ordered sender/receiver fingerprints. The sender nonce is also included as a direction marker so reflecting a proof fails even when two tabs share the same browser identity and fingerprint.

Ordinary sync payloads use two encryption layers: the workspace sync key seals the payload with AAD `zerocloud/v1/ws-inner || workspaceId || uint32(keyVersion) || messageType || syncId || partIndex || totalParts`; the Phase 4 session key seals that ciphertext with the outer sync header and peer-fingerprint AAD described above. Sync-purpose file offers are similarly workspace-key sealed and bound to workspace, key version, transfer ID, and sender/receiver fingerprints before being sent over the session-protected DataChannel. Quick Send stays outside workspace-key encryption and is disabled for peers that have not proved the current workspace key.

The `stale-key` control carries an empty plaintext protected by the outer session seal. Its key version and sequence are authenticated and it uses the same replay counter as other sync messages. When a peer reports a newer version, the browser waits up to 30 seconds for the workspace key and attempts one key refresh with a 10-second timeout; successful refresh restarts proof at the new version. Rotation immediately invalidates existing proof state. A peer removed from the workspace is marked no-access locally and its active transfers are stopped.

The protocol retains the 500-entry manifest and existing name/field limits. Fragment plaintext is at most 11 KiB, fragments are capped at 128, complete manifests are capped at 1 MiB, and each wire envelope is capped at 16 KiB. Incomplete assemblies expire after 30 seconds.

Known Checkpoint B limitations:

- The sync header (including message type, workspace ID, key version, sequence, and fragment sizes/counts) is visible to the peer browser, never the signalling server. DataChannels are additionally protected by DTLS.
- Chat is protected by DTLS and the transport session only, not by the workspace key. Clients disable chat to and from peers not verified at the current workspace key version.
- Workspace-key possession proves access to the current key, not that a peer is honest or that previously copied content has been erased. Removed members may collude with a remaining member who shares the new key.
- Key fetch and verification require an open, authenticated browser session. A missing key, denied key fetch, or failed proof leaves that peer without workspace data-plane access.

To test Checkpoint B, join the same workspace from two authenticated browser profiles and wait for both rows to show workspace verified. Confirm sync and chat become available only after that state. Rotate the workspace key and verify both remaining profiles re-prove at the new version. Remove a member with rotation and verify its peer row becomes no-access and transfers stop. `NEXT_PUBLIC_DEBUG_IGNORE_KICK=true` and `NEXT_PUBLIC_DEBUG_BLOCK_KEYFETCH=true` are development-only switches for exercising stale-key timeout behavior.

## Tests and known limitations

Run `pnpm test`, `pnpm typecheck`, and `pnpm lint`. API tests use `TEST_DATABASE_URL` and truncate tables between tests; never point it at a development or production database. Workspace crypto tests use Node WebCrypto and cover X25519/P-256 wrapping, self-wrap, wrong recipients, AAD tampering, sealed names, and invite-key sealing with correct and incorrect secrets.

- Identity backups are password-derived ciphertext. There is no password reset or recovery-key flow; older accounts must be recreated, and restoring copies the same identity onto another device.
- The server never receives plaintext private identity keys, but a database breach exposes encrypted backups and Argon2id hashes for offline guessing. A compromised deployment can serve JavaScript that captures passwords.
- Chat is protected by DTLS and the transport session only, not by the workspace key.
- Registration binds the submitted public key but does not prove private-key possession.
- JWTs in `sessionStorage` are exposed to JavaScript executing through XSS.
- Data-plane role enforcement is cooperative among honest clients.
- The server sees the social graph: account/workspace membership and when peers are online.
- Chat remains plaintext; Phase 4 encrypts file content and file metadata.

## Health and quality commands

```sh
curl http://localhost:4000/health
pnpm db:migrate
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

## Phase 8: deployment and demo preflight

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the Vercel + Render + Neon deployment, secret/public environment table, startup migrations, backups, rollback policy, and troubleshooting. The `/preflight` page checks secure context, browser crypto and storage, `/api/status` latency and database state, ICE candidate types, local identity, persistent storage, and build identifiers. It retries at most three times per check and distinguishes likely CORS failures from browser content blockers. Brave Shields and similar extensions can block the signal host; try a private window or turn off Shields for this site. Render continues to use `/health` for its health check. The copyable report contains only status/version information and a shortened identity fingerprint.

```mermaid
flowchart LR
  B[Browsers] -->|HTTPS| V[Vercel web app]
  B -->|HTTPS API and WSS signaling| R[Render signal service]
  B <-->|WebRTC DataChannel: DTLS| B
  R -->|pooled queries and direct migrations| N[(Neon PostgreSQL metadata)]
  B -->|STUN/TURN requests| M[Configured ICE servers]
```

The nonce-based Content Security Policy is produced by the Next.js proxy from the configured API origin, HTTPS/WSS signaling origin, and configured STUN/TURN hosts. Pages are dynamically rendered to provide a fresh nonce; this is acceptable for this app. Development permits `unsafe-eval` for the Next dev runtime. Production does not permit inline scripts without the per-request nonce.

## Anonymous Nearby discovery

See the [interface guide](docs/INTERFACE.md) for the Nearby and workspace layouts, responsive behavior, status labels, and sync count definition.

`/` is the Nearby front door for signed-in and logged-out visitors. `/nearby` redirects to `/`. Opening the screen opts the tab into visible presence. The browser sends a best-effort disable and closes its anonymous socket on route exit or `pagehide`; server close detection is authoritative. Backgrounding and network changes reconnect and publish a fresh peer ID when visibility remains enabled.

Nearby uses a dedicated unauthenticated `/ws/nearby` WebSocket endpoint. Its module owns in-memory groups and signaling state and imports no database, authentication, or workspace code. The authenticated `/ws` handles workspace and account signaling; the anonymous channel cannot reach those handlers. No Nearby presence, text, or transfer metadata is written to PostgreSQL. Health exposes only anonymous socket, enabled-peer, and group counts.

Room membership is held only in server memory and is independent of IP-group presence. Peer listings carry source sets (`network` and/or `room`), while join/leave events add or remove one source; a peer remains visible while any shared source remains. A room code is never included in logs. Closing a tab or leaving Nearby removes room membership when the WebSocket close/disable reaches the server. Room signaling uses the same 120 messages-per-minute per-socket limit as other Nearby signals.

The server groups clients by an HMAC of normalized client IP using `NEARBY_SECRET`. `TRUST_PROXY_HOPS` selects the trusted X-Forwarded-For entry from the right (`0` uses the socket address; default `1`). This is same-public-IP grouping, not LAN discovery: CGNAT, VPNs, and office or campus NAT can group strangers or split devices on one physical network. The six-character group ID is diagnostic only. The server reads client IP for grouping and rate limits but never persists it or logs it. `ALLOWED_ORIGIN` is checked for WebSocket upgrades. Origin checks deter casual browser abuse only; scripted clients can set Origin.

Anonymous Nearby room WebSocket protocol (strict JSON):

| Direction | Message | Fields | Meaning |
| --- | --- | --- | --- |
| Client → server | `room-create` | none | Create a room after `nearby-enable` |
| Client → server | `room-join` | `code` | Join an open room after local normalization |
| Client → server | `room-leave` | none | Leave only the room source |
| Client → server | `room-lock` | `locked` | Host changes whether new joins are accepted |
| Server → client | `room-created` | `code`, `expiresAt` | Room code and absolute expiry time |
| Server → client | `room-joined` | `peers`, `locked`, `host`, `expiresAt`, `iceServers`, `ttlSeconds`, `relayAvailable` | Snapshot plus room-only ICE config |
| Client → server | `room-ice-refresh` | none | Ask to refresh a provider credential |
| Server → client | `room-ice-refreshed` | `iceServers`, `ttlSeconds`, `relayAvailable` | Updated room ICE config, broadcast only to room members |
| Server → client | `room-closed` | `reason` | Room expired |
| Server → client | `room-locked` | `locked` | Lock state changed |
| Server → client | `nearby-peers` | `peers` | Snapshot with non-empty `sources: ('network' | 'room')[]` |
| Server → client | `nearby-peer-joined` | `peer`, `source` | Adds exactly one discovery source |
| Server → client | `nearby-peer-left` | `peerId`, `source` | Removes exactly one discovery source |
| Client ↔ server | `nearby-signal` | `to`/`from`, `data` | Relayed only while at least one shared source exists; 120 per socket per minute |

A nearby key is generated independently from account identity, non-extractable, and stored in a separate IndexedDB database. The fingerprint is SHA-256 of its raw public key. The server validates X25519 (32-byte raw key) or P-256 (65-byte uncompressed point) and computes the listed fingerprint itself. It cannot verify private-key possession; peers verify it with the nearby-only hello handshake. Aliases and fingerprint block lists are local browser storage. Clearing browser data silently creates a new device key and alias. Nearby peers can see each other's alias and fingerprint and can send connection requests, manual-accept file offers, and sealed text. No account name or workspace membership is disclosed by Nearby.

Nearby room codes let devices join the same ephemeral discovery group across different public IPs. Codes are six Crockford Base32 characters (about 1.07 billion possibilities), generated with a server CSPRNG, normalized for spaces, dashes, and common O/I/L substitutions, and kept only in memory. Rooms allow eight members, expire after two hours, disappear when empty, and support host locking and oldest-member host handover. Creation is limited to five per minute and three active rooms per source IP; joins are limited to ten per minute per source IP, and five consecutive failed joins trigger a five-minute IP block. Wrong, locked, expired, and full codes return the same generic error. Room peers use the same handshake, identity check, block list, and manual transfer acceptance as network peers. The server relays signaling only when two peers share an IP group or room. Both peers can see each other's public IP through their WebRTC connection; share codes only with people you trust.

### TURN and ICE credentials

Workspace ICE configuration is available only to authenticated sessions at `/api/ice-servers` (30 requests per user per minute). Set `ICE_MODE=provider` with a Cloudflare Realtime TURN key ID and server-side API token to issue short-lived credentials. `ICE_MODE=static` uses private TURN settings for authenticated sessions. Anonymous room members receive provider credentials in room WebSocket messages; they receive STUN only in static mode unless `NEARBY_ALLOW_STATIC_TURN=true`. Anonymous issuance is limited to 20 credentials per source IP per hour and 500 per server per UTC day by default. The global counter is in memory and resets on process restart, so use an upstream quota for multi-instance deployments. Keep provider secrets on the signal service. Configure `NEXT_PUBLIC_ICE_URLS` with the ICE hostnames allowed by the web Content Security Policy. The previous TURN credential was public in the web bundle and must be rotated in the provider dashboard before deployment.

Nearby room peers report `DIRECT` or `RELAYED` from the selected ICE candidate pair. Files larger than 50 MB are blocked only when the room connection is relayed; the receiver also declines an oversized offer when its selected pair is relayed. Direct room transfers, same-network transfers, smaller files, and text are unaffected.

The Phase 4 hello fields remain unchanged. On the nearby channel only, each side commits to SHA-256 of the exact hello JSON string before revealing hello (`hello-commit`, at most 128 bytes). A hello without a prior commitment, a duplicate commitment, or a commitment mismatch fails and closes the channel. The session key then seals the ready confirmation. Safety words use `sas-wordlist-v1`: SHA-256 of UTF-8 `zerocloud/v1/sas` followed by the two raw 32-byte fingerprints sorted bytewise and the two raw 32-byte hello nonces sorted independently bytewise. The digest is read MSB-first as consecutive 11-bit indices into the bundled 2048-entry list; the first four words are shown only when the user chooses Verify. The words are meaningful only because of commit-then-reveal. The 44 bits give an attacker a 2^-44 chance per attempt; a failed attempt appears to users as mismatching words. Compare them over a trusted channel. A malicious server can still deny service or attempt an active relay attack.

| Limit | Default |
| --- | ---: |
| WebSocket payload | 32 KiB |
| Concurrent sockets per IP | 10 |
| New connections per IP | 20 per minute |
| Peers per group | 30 |
| Enable/disable per socket | 6 per minute |
| Relayed signals per socket | 120 per minute |
| Time to enable after connect | 15 seconds |
| Global anonymous sockets | `NEARBY_MAX_SOCKETS=2000` |
| Heartbeat | 20 seconds; terminate after 2 missed pongs |

File transfers reuse the existing sealed metadata and chunk transfer implementation over `zc-nearby`. Every transfer requires manual acceptance. Receivers allow at most three pending offers per peer and ten offers per peer per minute; excess and blocked-fingerprint offers are auto-declined. Text is sealed with the nearby control AAD, capped at 4 KiB, replay-protected, and rendered as plain text. A link is never opened or linked automatically; the explicit Open action requires a single trimmed HTTP(S) URL of at most 2048 characters without username or password and shows its ASCII hostname.

Workspace invites remain account-based for workspace owners and travel sealed over Nearby. The recipient may accept while logged out; the invite secret stays in root-provider memory during client-side login or registration and is redeemed through the existing flow. A reload loses this in-memory secret; the sender's server-backed pending-invite list remains authoritative until expiry or revoke. Invite acknowledgement is best-effort.

For a deployment-level transfer, database, invitation, proxy, log, and load checklist, see [docs/NEARBY_VERIFICATION.md](docs/NEARBY_VERIFICATION.md). The conservative socket-cap check is `pnpm test:load-nearby wss://signal.example.com/ws/nearby`; it opens ten sockets and expects the eleventh to be refused with HTTP 429. At the global cap, the server closes the accepted socket with code `4425` and reason `Nearby global capacity reached (NEARBY_MAX_SOCKETS)`.
