-- Short-lived one-time codes for Electron deep-link login.
-- Avoids putting long Clerk JWTs into opencluely:// URLs (Windows truncates them).

CREATE TABLE IF NOT EXISTS auth_handoffs (
  code UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_token TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS auth_handoffs_expires_idx
  ON auth_handoffs (expires_at);
