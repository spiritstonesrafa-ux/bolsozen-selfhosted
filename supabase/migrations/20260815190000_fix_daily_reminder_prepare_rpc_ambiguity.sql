-- Qualify every claim/subscription column because the RETURNS TABLE output
-- variables share names with columns returned by the inner queries.
CREATE OR REPLACE FUNCTION public.prepare_daily_reminder_batch(
  p_timestamp text,
  p_nonce uuid,
  p_signature text
)
RETURNS TABLE (
  delivery_id uuid,
  subscription_id uuid,
  endpoint text,
  p256dh text,
  auth text,
  attempt_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  parsed_timestamp timestamptz;
  preference record;
  subscription record;
  claim_id uuid;
  claimed_attempt_count integer;
  local_clock timestamp;
  target_time time;
  hour_part integer;
  minute_part integer;
BEGIN
  BEGIN
    parsed_timestamp := p_timestamp::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END;

  PERFORM internal.verify_scheduler_hmac(
    'prepare',
    p_timestamp,
    p_nonce,
    p_signature,
    'v1' || chr(10) || 'prepare' || chr(10) || p_timestamp || chr(10) || p_nonce::text
  );

  FOR preference IN
    SELECT pref.user_id, pref.daily_reminder_time, pref.timezone
      FROM public.notification_preferences AS pref
     WHERE pref.daily_reminder_enabled = true
     ORDER BY pref.user_id
     LIMIT 500
  LOOP
    IF preference.timezone IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_timezone_names AS tz WHERE tz.name = preference.timezone)
       OR preference.daily_reminder_time IS NULL
       OR preference.daily_reminder_time::text !~ '^([0-9]{2}):([0-9]{2})(:[0-9]{2})?$' THEN
      CONTINUE;
    END IF;

    hour_part := substring(preference.daily_reminder_time::text FROM 1 FOR 2)::integer;
    minute_part := substring(preference.daily_reminder_time::text FROM 4 FOR 2)::integer;
    IF hour_part > 23 OR minute_part > 59 THEN
      CONTINUE;
    END IF;

    local_clock := parsed_timestamp AT TIME ZONE preference.timezone;
    target_time := make_time(hour_part, minute_part, 0);
    IF local_clock::time < target_time
       OR local_clock::time > target_time + interval '1 minute' THEN
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM public.push_subscriptions AS available_subscription
       WHERE available_subscription.user_id = preference.user_id
    ) THEN
      CONTINUE;
    END IF;

    claim_id := NULL;
    claimed_attempt_count := NULL;
    SELECT claim.id, claim.attempt_count
      INTO claim_id, claimed_attempt_count
      FROM public.claim_daily_reminder_delivery(
        preference.user_id,
        'DAILY_ENTRY_REMINDER',
        local_clock::date,
        parsed_timestamp,
        2,
        45
      ) AS claim
     LIMIT 1;
    IF claim_id IS NULL THEN
      CONTINUE;
    END IF;

    FOR subscription IN
      SELECT push_subscription.id,
             push_subscription.endpoint,
             push_subscription.p256dh,
             push_subscription.auth
        FROM public.push_subscriptions AS push_subscription
       WHERE push_subscription.user_id = preference.user_id
       ORDER BY push_subscription.id
       LIMIT 50
    LOOP
      delivery_id := claim_id;
      subscription_id := subscription.id;
      endpoint := subscription.endpoint;
      p256dh := subscription.p256dh;
      auth := subscription.auth;
      attempt_count := claimed_attempt_count;
      RETURN NEXT;
    END LOOP;
  END LOOP;
END;
$function$;

ALTER FUNCTION public.prepare_daily_reminder_batch(text, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prepare_daily_reminder_batch(text, uuid, text)
  FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_daily_reminder_batch(text, uuid, text) TO anon;
