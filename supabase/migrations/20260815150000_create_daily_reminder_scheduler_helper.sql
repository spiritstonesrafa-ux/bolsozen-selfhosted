-- Internal, zero-argument bridge for optional scheduler activation.
-- This migration creates no secret and schedules no job.
-- Without a Vault webhook URL, the function returns NULL without an HTTP call.
CREATE SCHEMA IF NOT EXISTS internal;

REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA internal TO postgres;

-- pg_net stores request headers and responses; client roles must not read them.
REVOKE ALL ON TABLE net.http_request_queue, net._http_response FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION internal.invoke_daily_reminder_hook()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  webhook_url_count integer;
  webhook_url text;
  secret_count integer;
  secret_value text;
  request_id bigint;
BEGIN
  SELECT count(*)::integer
    INTO webhook_url_count
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_webhook_url';

  IF webhook_url_count <> 1 THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret
    INTO webhook_url
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_webhook_url';

  IF webhook_url IS NULL OR webhook_url = '' THEN
    RETURN NULL;
  END IF;

  IF webhook_url !~ '^https://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'notification webhook URL is invalid';
  END IF;

  SELECT count(*)::integer
    INTO secret_count
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_cron_secret';

  IF secret_count <> 1 THEN
    RAISE EXCEPTION 'scheduler secret unavailable';
  END IF;

  SELECT decrypted_secret
    INTO secret_value
    FROM vault.decrypted_secrets
   WHERE name = 'bolsozen_notification_cron_secret';

  IF secret_value IS NULL OR secret_value = '' THEN
    RAISE EXCEPTION 'scheduler secret unavailable';
  END IF;

  request_id := net.http_post(
    url := webhook_url,
    body := '{"source":"daily-reminder-scheduler"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-notification-cron-secret', secret_value
    ),
    timeout_milliseconds := 20000
  );

  RETURN request_id;
END;
$function$;

ALTER FUNCTION internal.invoke_daily_reminder_hook() OWNER TO postgres;
REVOKE ALL ON FUNCTION internal.invoke_daily_reminder_hook() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.invoke_daily_reminder_hook() TO postgres;
