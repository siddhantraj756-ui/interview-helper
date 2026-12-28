-- One row per managed provider attempt. No customer content or raw errors.
ALTER TABLE usage_sessions ADD UNIQUE (user_id, id);
CREATE TABLE provider_usage (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id),
  session_id UUID,
  FOREIGN KEY (user_id,session_id) REFERENCES usage_sessions(user_id,id),
  environment TEXT NOT NULL CHECK (environment IN ('test','live')),
  provider TEXT NOT NULL CHECK (provider IN ('openai','gemini','azure')),
  model TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  outcome TEXT NOT NULL CHECK (outcome IN ('running','completed','failed','cancelled')),
  input_tokens BIGINT CHECK (input_tokens >= 0),
  output_tokens BIGINT CHECK (output_tokens >= 0),
  images SMALLINT NOT NULL CHECK (images BETWEEN 0 AND 1),
  audio_bytes BIGINT NOT NULL CHECK (audio_bytes >= 0),
  cost_inr NUMERIC(20,9) CHECK (cost_inr >= 0)
);
CREATE INDEX provider_usage_period ON provider_usage(environment,started_at);
CREATE INDEX provider_usage_session ON provider_usage(session_id) WHERE session_id IS NOT NULL;
