-- Operator roles are granted outside the API by the audited role script.
CREATE TABLE admin_roles (
  user_id UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('support','credits','finance','plans')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID REFERENCES users(id),
  actor_label TEXT NOT NULL CHECK (length(actor_label) BETWEEN 1 AND 320),
  action TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  target_user_id UUID REFERENCES users(id),
  reference TEXT,
  outcome TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}',
  request_key TEXT CHECK (request_key IS NULL OR length(request_key) BETWEEN 8 AND 128),
  UNIQUE (actor_label, request_key)
);
CREATE INDEX admin_audit_target ON admin_audit_logs(target_user_id, id DESC);

CREATE FUNCTION prevent_admin_audit_edit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Admin audit log is append-only.';
END;
$$;
CREATE TRIGGER admin_audit_immutable BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_admin_audit_edit();

ALTER TABLE payments ADD COLUMN refunded_paise BIGINT NOT NULL DEFAULT 0
  CHECK (refunded_paise >= 0 AND refunded_paise <= amount_paise);

ALTER TABLE plans ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Refunds and disputes hold the unspent share of one purchase grant until the
-- provider confirms the outcome. Spent seconds are recorded, never clawed back.
CREATE TABLE refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('refund','dispute')),
  payment_id UUID NOT NULL REFERENCES payments(id),
  user_id UUID NOT NULL REFERENCES users(id),
  provider_ref TEXT UNIQUE,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  seconds INTEGER NOT NULL CHECK (seconds >= 0),
  held_seconds INTEGER NOT NULL DEFAULT 0 CHECK (held_seconds BETWEEN 0 AND seconds),
  reversed_seconds INTEGER CHECK (reversed_seconds BETWEEN 0 AND seconds),
  status TEXT NOT NULL CHECK (status IN ('review','pending','processing','processed','failed','rejected')),
  requested_by UUID REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  reason TEXT,
  failure_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  CHECK ((status IN ('processed','failed','rejected')) = (settled_at IS NOT NULL)),
  CHECK ((status = 'processed') = (reversed_seconds IS NOT NULL))
);
CREATE UNIQUE INDEX refunds_one_open ON refunds(payment_id)
  WHERE kind = 'refund' AND status IN ('review','pending','processing');
CREATE INDEX refunds_by_user ON refunds(user_id, created_at DESC);
