CREATE TABLE desktop_logins (
  id UUID PRIMARY KEY,
  subject TEXT NOT NULL,
  clerk_session TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  previous_digest TEXT,
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  access_until TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX desktop_login_expiry ON desktop_logins(expires_at);
