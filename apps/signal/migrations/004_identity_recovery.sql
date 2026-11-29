ALTER TABLE users
  ADD COLUMN kdf_iterations integer NOT NULL DEFAULT 600000 CHECK (kdf_iterations >= 100000),
  ADD COLUMN token_version integer NOT NULL DEFAULT 0 CHECK (token_version >= 0);

CREATE TABLE identity_backups (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  alg text NOT NULL CHECK (alg IN ('X25519', 'P-256')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  blob text NOT NULL,
  version integer NOT NULL CHECK (version = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
