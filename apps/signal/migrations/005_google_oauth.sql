ALTER TABLE users
  ADD COLUMN auth_provider text NOT NULL DEFAULT 'password'
    CHECK (auth_provider IN ('password', 'google')),
  ADD COLUMN google_sub text,
  ADD COLUMN email_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN kdf_salt bytea;

ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL,
  ALTER COLUMN public_key DROP NOT NULL,
  ALTER COLUMN key_alg DROP NOT NULL,
  ALTER COLUMN fingerprint DROP NOT NULL;

ALTER TABLE users
  ADD CONSTRAINT users_google_sub_key UNIQUE (google_sub),
  ADD CONSTRAINT users_auth_identity_check CHECK (
    (
      auth_provider = 'password'
      AND google_sub IS NULL
      AND password_hash IS NOT NULL
      AND public_key IS NOT NULL
      AND key_alg IS NOT NULL
      AND fingerprint IS NOT NULL
      AND kdf_salt IS NULL
    )
    OR
    (
      auth_provider = 'google'
      AND google_sub IS NOT NULL
      AND password_hash IS NULL
      AND (
        (public_key IS NULL AND key_alg IS NULL AND fingerprint IS NULL AND kdf_salt IS NULL)
        OR
        (public_key IS NOT NULL AND key_alg IS NOT NULL AND fingerprint IS NOT NULL AND kdf_salt IS NOT NULL)
      )
    )
  );

CREATE TABLE oauth_tickets (
  id uuid PRIMARY KEY,
  ticket_hash bytea NOT NULL UNIQUE,
  google_sub text NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  return_to text NOT NULL,
  channel_name text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_tickets_expiry ON oauth_tickets(expires_at);
