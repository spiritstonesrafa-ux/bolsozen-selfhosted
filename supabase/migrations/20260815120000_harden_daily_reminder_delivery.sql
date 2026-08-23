ALTER TABLE public.notification_deliveries
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz;

UPDATE public.notification_deliveries
SET
  attempt_count = GREATEST(attempt_count, 1),
  last_attempt_at = COALESCE(last_attempt_at, created_at)
WHERE status IN ('pending', 'failed')
  AND (attempt_count = 0 OR last_attempt_at IS NULL);

CREATE OR REPLACE FUNCTION public.claim_daily_reminder_delivery(
  p_user_id uuid,
  p_notification_type text,
  p_local_date date,
  p_now timestamptz,
  p_max_attempts integer,
  p_stale_after_seconds integer
)
RETURNS TABLE (id uuid, attempt_count integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  claimed_id uuid;
  claimed_attempt_count integer;
BEGIN
  IF p_max_attempts < 1 OR p_stale_after_seconds < 1 THEN
    RAISE EXCEPTION 'invalid reminder claim limits';
  END IF;

  INSERT INTO public.notification_deliveries (
    user_id,
    notification_type,
    local_date,
    status,
    attempt_count,
    last_attempt_at
  )
  VALUES (
    p_user_id,
    p_notification_type,
    p_local_date,
    'pending',
    1,
    p_now
  )
  ON CONFLICT (user_id, notification_type, local_date) DO NOTHING
  RETURNING notification_deliveries.id, notification_deliveries.attempt_count
    INTO claimed_id, claimed_attempt_count;

  IF claimed_id IS NULL THEN
    UPDATE public.notification_deliveries AS delivery
    SET
      status = 'pending',
      attempt_count = delivery.attempt_count + 1,
      last_attempt_at = p_now
    WHERE delivery.user_id = p_user_id
      AND delivery.notification_type = p_notification_type
      AND delivery.local_date = p_local_date
      AND delivery.sent_at IS NULL
      AND delivery.attempt_count < p_max_attempts
      AND (
        delivery.status IN ('failed', 'pending')
        AND delivery.last_attempt_at <=
          p_now - make_interval(secs => p_stale_after_seconds)
      )
    RETURNING delivery.id, delivery.attempt_count
      INTO claimed_id, claimed_attempt_count;
  END IF;

  IF claimed_id IS NOT NULL THEN
    RETURN QUERY SELECT claimed_id, claimed_attempt_count;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_daily_reminder_delivery(
  uuid,
  text,
  date,
  timestamptz,
  integer,
  integer
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_daily_reminder_delivery(
  uuid,
  text,
  date,
  timestamptz,
  integer,
  integer
) TO service_role;

COMMENT ON FUNCTION public.claim_daily_reminder_delivery(
  uuid,
  text,
  date,
  timestamptz,
  integer,
  integer
) IS 'Atomically creates or reclaims one bounded daily reminder delivery attempt.';
