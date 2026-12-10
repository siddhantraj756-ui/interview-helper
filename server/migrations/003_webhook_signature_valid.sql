-- Align webhook_events with billing service insert shape
ALTER TABLE webhook_events
  ADD COLUMN IF NOT EXISTS signature_valid BOOLEAN NOT NULL DEFAULT FALSE;
