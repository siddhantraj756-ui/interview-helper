-- Existing sessions have no reliable record of earlier pauses.
ALTER TABLE usage_sessions ADD COLUMN pauses_tracked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE usage_sessions ALTER COLUMN pauses_tracked SET DEFAULT TRUE;
CREATE TABLE session_pauses (
  session_id UUID NOT NULL REFERENCES usage_sessions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  paused_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ CHECK (finished_at >= paused_at),
  PRIMARY KEY (session_id, revision)
);

CREATE FUNCTION record_session_pause() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'paused' THEN
    INSERT INTO session_pauses(session_id,revision,paused_at)
      VALUES (NEW.id,NEW.revision,NEW.confirmed_at);
  ELSIF OLD.status = 'paused' THEN
    UPDATE session_pauses SET finished_at=NEW.confirmed_at
      WHERE session_id=NEW.id AND finished_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
-- Revision zero is the temporary paused state during initial authorization.
CREATE TRIGGER usage_pause_change AFTER UPDATE OF status ON usage_sessions
  FOR EACH ROW WHEN (OLD.revision > 0 AND OLD.status <> NEW.status)
  EXECUTE FUNCTION record_session_pause();
