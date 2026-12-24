-- The start request UUID is the session ID. Each revision owns one reservation
-- whose grant allocations are the immutable reserve rows in credit_ledger.
CREATE TABLE usage_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES credit_wallets(user_id),
  device_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','paused','ended','exhausted','timed_out')),
  started_at TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL,
  authorized_until TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  consumed_seconds INTEGER NOT NULL DEFAULT 0 CHECK (consumed_seconds >= 0),
  remainder_ms INTEGER NOT NULL DEFAULT 0 CHECK (remainder_ms BETWEEN 0 AND 999),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  reservation_id TEXT,
  held_seconds INTEGER NOT NULL DEFAULT 0 CHECK (held_seconds BETWEEN 0 AND 30),
  CHECK ((status = 'active') = (authorized_until IS NOT NULL)),
  CHECK ((status = 'active') = (reservation_id IS NOT NULL)),
  CHECK ((status = 'active') = (held_seconds > 0)),
  CHECK ((status IN ('ended','exhausted','timed_out')) = (ended_at IS NOT NULL)),
  CHECK (authorized_until IS NULL OR authorized_until > confirmed_at)
);
CREATE UNIQUE INDEX usage_one_open ON usage_sessions(user_id) WHERE ended_at IS NULL;
CREATE INDEX usage_deadlines ON usage_sessions(authorized_until) WHERE status='active';
CREATE INDEX usage_history ON usage_sessions(user_id, started_at DESC);
