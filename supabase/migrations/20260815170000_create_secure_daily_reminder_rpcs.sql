-- Scheduler RPCs authenticated by a Vault-backed HMAC.
-- No scheduler job, HTTP call, or secret value is created here.
CREATE SCHEMA IF NOT EXISTS internal;

CREATE TABLE IF NOT EXISTS internal.scheduler_request_nonces (
  nonce uuid PRIMARY KEY,
  action text NOT NULL CHECK (action IN ('prepare', 'finalize')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION internal.verify_scheduler_hmac(
  p_action text,
  p_timestamp text,
  p_nonce uuid,
  p_signature text,
  p_canonical_payload text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  secret_count integer;
  secret_value text;
  expected bytea;
  provided bytea;
  parsed_timestamp timestamptz;
  difference_seconds numeric;
  mismatch_sum bigint;
BEGIN
  IF p_action NOT IN ('prepare', 'finalize')
     OR p_nonce IS NULL
     OR p_timestamp IS NULL
     OR p_signature IS NULL
     OR p_signature !~ '^[0-9a-fA-F]{64}$'
     OR p_canonical_payload IS NULL THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  BEGIN
    parsed_timestamp := p_timestamp::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END;

  difference_seconds := abs(extract(epoch FROM (clock_timestamp() - parsed_timestamp)));
  IF difference_seconds > 120 THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  SELECT count(*)::integer
    INTO secret_count
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_cron_secret';
  IF secret_count <> 1 THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  SELECT decrypted_secret INTO secret_value
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_cron_secret';
  IF secret_value IS NULL OR secret_value = '' THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  expected := extensions.hmac(p_canonical_payload, secret_value, 'sha256');
  provided := decode(lower(p_signature), 'hex');
  SELECT sum(get_byte(expected, i) # get_byte(provided, i))::bigint
    INTO mismatch_sum
    FROM generate_series(0, 31) AS series(i);
  IF mismatch_sum <> 0 THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  DELETE FROM internal.scheduler_request_nonces
   WHERE created_at < clock_timestamp() - interval '24 hours';
  BEGIN
    INSERT INTO internal.scheduler_request_nonces (nonce, action)
    VALUES (p_nonce, p_action);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END;
END;
$function$;

ALTER FUNCTION internal.verify_scheduler_hmac(text, text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION internal.verify_scheduler_hmac(text, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated;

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
    SELECT user_id, daily_reminder_time, timezone
      FROM public.notification_preferences
     WHERE daily_reminder_enabled = true
     ORDER BY user_id
     LIMIT 500
  LOOP
    IF preference.timezone IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = preference.timezone)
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
      SELECT 1 FROM public.push_subscriptions
       WHERE user_id = preference.user_id
    ) THEN
      CONTINUE;
    END IF;

    claim_id := NULL;
    claimed_attempt_count := NULL;
    SELECT id, attempt_count
      INTO claim_id, claimed_attempt_count
      FROM public.claim_daily_reminder_delivery(
        preference.user_id,
        'DAILY_ENTRY_REMINDER',
        local_clock::date,
        parsed_timestamp,
        2,
        45
      )
     LIMIT 1;
    IF claim_id IS NULL THEN
      CONTINUE;
    END IF;

    FOR subscription IN
      SELECT id, endpoint, p256dh, auth
        FROM public.push_subscriptions
       WHERE user_id = preference.user_id
       ORDER BY id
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

CREATE OR REPLACE FUNCTION public.finalize_daily_reminder_delivery(
  p_timestamp text,
  p_nonce uuid,
  p_signature text,
  p_delivery_id uuid,
  p_result text,
  p_expired_subscription_ids uuid[] DEFAULT '{}'::uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  parsed_timestamp timestamptz;
  delivery_user_id uuid;
  delivery_status text;
  delivery_type text;
  valid_expired_count integer;
  requested_expired_count integer := coalesce(array_length(p_expired_subscription_ids, 1), 0);
  canonical_expired_ids text;
  expired_id uuid;
  deleted_count integer := 0;
BEGIN
  IF p_delivery_id IS NULL OR p_result NOT IN ('sent', 'failed') THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;
  BEGIN
    parsed_timestamp := p_timestamp::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END;

  SELECT coalesce(string_agg(id::text, ',' ORDER BY id::text), '')
    INTO canonical_expired_ids
    FROM unnest(coalesce(p_expired_subscription_ids, '{}'::uuid[])) AS ids(id);
  PERFORM internal.verify_scheduler_hmac(
    'finalize',
    p_timestamp,
    p_nonce,
    p_signature,
    'v1' || chr(10) || 'finalize' || chr(10) || p_timestamp || chr(10) || p_nonce::text || chr(10)
      || lower(p_delivery_id::text) || chr(10) || p_result || chr(10) || canonical_expired_ids
  );

  SELECT user_id, status, notification_type
    INTO delivery_user_id, delivery_status, delivery_type
    FROM public.notification_deliveries
   WHERE id = p_delivery_id;
  IF delivery_user_id IS NULL OR delivery_type <> 'DAILY_ENTRY_REMINDER' THEN
    RAISE EXCEPTION 'scheduler request rejected';
  END IF;

  IF delivery_status IN ('sent', 'failed') THEN
    RETURN jsonb_build_object('status', 'already_finalized', 'deleted_count', 0);
  END IF;

  IF requested_expired_count > 0 THEN
    SELECT count(*)::integer
      INTO valid_expired_count
      FROM public.push_subscriptions
     WHERE id = ANY(p_expired_subscription_ids)
       AND user_id = delivery_user_id;
    IF valid_expired_count <> requested_expired_count THEN
      RAISE EXCEPTION 'scheduler request rejected';
    END IF;
  END IF;

  IF p_result = 'sent' THEN
    UPDATE public.notification_deliveries
       SET status = 'sent', sent_at = parsed_timestamp
     WHERE id = p_delivery_id AND status = 'pending' AND sent_at IS NULL;
  ELSE
    UPDATE public.notification_deliveries
       SET status = 'failed'
     WHERE id = p_delivery_id AND status = 'pending' AND sent_at IS NULL;
  END IF;

  FOREACH expired_id IN ARRAY coalesce(p_expired_subscription_ids, '{}'::uuid[]) LOOP
    DELETE FROM public.push_subscriptions
     WHERE id = expired_id AND user_id = delivery_user_id;
    deleted_count := deleted_count + 1;
  END LOOP;

  RETURN jsonb_build_object('status', p_result, 'deleted_count', deleted_count);
END;
$function$;

ALTER FUNCTION public.finalize_daily_reminder_delivery(text, uuid, text, uuid, text, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finalize_daily_reminder_delivery(text, uuid, text, uuid, text, uuid[])
  FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_daily_reminder_delivery(text, uuid, text, uuid, text, uuid[]) TO anon;
