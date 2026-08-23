-- Prepare scheduler extensions for a later, separately reviewed activation.
-- This migration intentionally creates no jobs, secrets, HTTP calls, or helpers.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
