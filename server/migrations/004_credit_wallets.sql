-- No production offers or automatic credits. Prices are in currency subunits.
CREATE TABLE plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  name TEXT NOT NULL,
  price_paise BIGINT NOT NULL CHECK (price_paise >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  seconds INTEGER NOT NULL CHECK (seconds > 0),
  bonus_seconds INTEGER NOT NULL DEFAULT 0 CHECK (bonus_seconds >= 0),
  validity_days INTEGER CHECK (validity_days > 0),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (code, revision)
);

CREATE TABLE credit_wallets (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  available_seconds INTEGER NOT NULL DEFAULT 0 CHECK (available_seconds >= 0),
  reserved_seconds INTEGER NOT NULL DEFAULT 0 CHECK (reserved_seconds >= 0),
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0)
);

CREATE FUNCTION create_user_wallet() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO credit_wallets(user_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER users_add_wallet AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION create_user_wallet();

INSERT INTO credit_wallets(user_id) SELECT id FROM users;

CREATE TABLE credit_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  issued_order BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  user_id UUID NOT NULL REFERENCES credit_wallets(user_id),
  plan_id UUID REFERENCES plans(id),
  source_type TEXT NOT NULL CHECK (source_type IN ('purchase','trial','promotion','support')),
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  original_seconds INTEGER NOT NULL CHECK (original_seconds > 0),
  available_seconds INTEGER NOT NULL CHECK (available_seconds >= 0),
  reserved_seconds INTEGER NOT NULL DEFAULT 0 CHECK (reserved_seconds >= 0),
  granted_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ CHECK (expires_at > granted_at),
  CHECK (available_seconds + reserved_seconds <= original_seconds),
  UNIQUE (source_type, source_id),
  UNIQUE (user_id, id)
);

CREATE INDEX credit_grants_expiry ON credit_grants(user_id, expires_at, granted_at, issued_order)
  WHERE available_seconds > 0 OR reserved_seconds > 0;

-- One operation can allocate several grants. Each row references one grant.
CREATE TABLE credit_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL,
  grant_id UUID NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('grant','reserve','consume','release','expire','reverse')),
  reservation_id TEXT,
  available_delta INTEGER NOT NULL,
  reserved_delta INTEGER NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  FOREIGN KEY (user_id, grant_id) REFERENCES credit_grants(user_id, id),
  UNIQUE (user_id, operation_id, grant_id),
  FOREIGN KEY (user_id, reservation_id, grant_id)
    REFERENCES credit_ledger(user_id, operation_id, grant_id),
  CHECK ((kind IN ('consume','release')) = (reservation_id IS NOT NULL)),
  CHECK (CASE kind
    WHEN 'grant' THEN available_delta > 0 AND reserved_delta = 0
    WHEN 'reserve' THEN available_delta < 0 AND reserved_delta = -available_delta
    WHEN 'consume' THEN available_delta = 0 AND reserved_delta < 0
    WHEN 'release' THEN available_delta > 0 AND reserved_delta = -available_delta
    WHEN 'reverse' THEN available_delta < 0 AND reserved_delta = 0
    WHEN 'expire' THEN available_delta <= 0 AND reserved_delta <= 0 AND available_delta + reserved_delta < 0
  END)
);
CREATE INDEX credit_ledger_history ON credit_ledger(user_id, id DESC);
CREATE INDEX credit_ledger_reservation ON credit_ledger(user_id, reservation_id)
  WHERE reservation_id IS NOT NULL;

CREATE FUNCTION prevent_credit_ledger_edit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Credit ledger is append-only. Record a compensating entry.';
END;
$$;
CREATE TRIGGER credit_ledger_immutable BEFORE UPDATE OR DELETE ON credit_ledger
  FOR EACH ROW EXECUTE FUNCTION prevent_credit_ledger_edit();
