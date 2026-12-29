-- Shared rolling windows. Buckets contain opaque digests and ephemeral request IDs only.
CREATE TABLE request_limits (
  bucket TEXT PRIMARY KEY,
  starts BIGINT[] NOT NULL DEFAULT '{}',
  active JSONB NOT NULL DEFAULT '{}',
  touched_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX request_limits_cleanup ON request_limits(touched_at);

-- Lock only the caller's bucket. The database clock and row lock are shared by all replicas.
CREATE FUNCTION claim_request(p_bucket text, p_limit int, p_slot text, p_ttl_ms bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  b public.request_limits%ROWTYPE;
  ms bigint;
BEGIN
  INSERT INTO public.request_limits(bucket) VALUES(p_bucket)
    ON CONFLICT(bucket) DO UPDATE SET touched_at=clock_timestamp() RETURNING * INTO b;
  ms := floor(extract(epoch FROM clock_timestamp()) * 1000);
  b.starts := ARRAY(SELECT t FROM unnest(b.starts) t WHERE t > ms-60000);
  IF cardinality(b.starts) >= p_limit THEN RETURN false; END IF;
  IF p_slot IS NOT NULL THEN
    SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO b.active
      FROM jsonb_each_text(b.active) WHERE value::bigint > ms;
    IF (SELECT count(*) FROM jsonb_object_keys(b.active)) >= 3 THEN RETURN false; END IF;
    b.active := b.active || jsonb_build_object(p_slot, ms + p_ttl_ms);
  END IF;
  UPDATE public.request_limits SET starts=array_append(b.starts, ms), active=b.active WHERE bucket=p_bucket;
  RETURN true;
END;
$$;
