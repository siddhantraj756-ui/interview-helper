-- Rows created by the original subscription checkout retain NULL pack fields.
ALTER TABLE payments
  ADD COLUMN provider_mode TEXT,
  ADD COLUMN plan_id UUID REFERENCES plans(id),
  ADD COLUMN plan_code TEXT,
  ADD COLUMN plan_revision INTEGER,
  ADD COLUMN plan_name TEXT,
  ADD COLUMN grant_seconds INTEGER,
  ADD COLUMN validity_days INTEGER,
  ADD CONSTRAINT prepaid_order_terms CHECK (
    (provider_mode IS NULL AND plan_id IS NULL) OR
    (provider_mode IS NOT NULL AND provider_mode IN ('razorpay_test', 'razorpay_live')
      AND subscription_id IS NULL AND plan_id IS NOT NULL AND plan_code IS NOT NULL
      AND plan_name IS NOT NULL AND plan_revision IS NOT NULL AND plan_revision > 0
      AND grant_seconds IS NOT NULL AND grant_seconds > 0
      AND (validity_days IS NULL OR validity_days > 0) AND idempotency_key IS NOT NULL)
  );

CREATE UNIQUE INDEX prepaid_order_reference ON payments(provider_mode, razorpay_order_id)
  WHERE provider_mode IS NOT NULL;

CREATE TABLE payment_attempts (
  razorpay_payment_id TEXT PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id),
  status TEXT NOT NULL CHECK (status IN ('created','authorized','failed','captured')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX payment_attempt_history ON payment_attempts(payment_id, updated_at);
ALTER TABLE webhook_events DROP CONSTRAINT webhook_events_status_check,
  ADD CONSTRAINT webhook_events_status_check
    CHECK (status IN ('received','processing','processed','ignored','failed')),
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN processing_started_at TIMESTAMPTZ;
