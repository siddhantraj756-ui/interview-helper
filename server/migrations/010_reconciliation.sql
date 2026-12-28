-- One row per reconciliation issue. A notification is sent when an issue
-- first opens or reopens, not on every sweep.
CREATE TABLE ops_alerts (
  key TEXT PRIMARY KEY CHECK (length(key) BETWEEN 3 AND 240),
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical','warning')),
  user_id UUID REFERENCES users(id),
  reference TEXT,
  details JSONB NOT NULL DEFAULT '{}',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  occurrences INTEGER NOT NULL DEFAULT 1 CHECK (occurrences > 0)
);
CREATE INDEX ops_alerts_open ON ops_alerts(opened_at) WHERE resolved_at IS NULL;

-- Pending orders are re-checked with the provider on a widening interval.
ALTER TABLE payments ADD COLUMN checked_at TIMESTAMPTZ;
CREATE INDEX payments_pending_check ON payments(created_at)
  WHERE status = 'pending' AND provider_mode IS NOT NULL;

-- A second capture on a fulfilled order never grants time. It is recorded
-- for refund and marked once the provider accepts that refund.
ALTER TABLE payment_attempts ADD COLUMN refunded_at TIMESTAMPTZ;
