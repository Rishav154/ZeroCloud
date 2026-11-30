ALTER TABLE users
  ADD COLUMN vault_password_hash text;

ALTER TABLE users
  DROP CONSTRAINT users_auth_identity_check;

ALTER TABLE users
  ADD CONSTRAINT users_auth_identity_check CHECK (
    (
      auth_provider = 'password'
      AND google_sub IS NULL
      AND password_hash IS NOT NULL
      AND vault_password_hash IS NULL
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
        (
          public_key IS NULL AND key_alg IS NULL AND fingerprint IS NULL
          AND kdf_salt IS NULL AND vault_password_hash IS NULL
        )
        OR
        (
          public_key IS NOT NULL AND key_alg IS NOT NULL AND fingerprint IS NOT NULL
          AND kdf_salt IS NOT NULL
        )
      )
    )
  );
