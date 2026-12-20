-- 0020 launch hardening.
-- Sign-in: a session waiting on its second factor is revoked after a few wrong codes, so a stolen
-- password alone cannot be used to guess codes.
ALTER TABLE sessions ADD COLUMN mfa_failures smallint NOT NULL DEFAULT 0;

-- Platform health for alarms (worker task ops:health, once a minute; it reads the job queue itself,
-- which the app role already owns). Aggregates only: no tenant ids,
-- names or addresses leave this function, so the operator log it feeds holds no customer data.
CREATE FUNCTION app_ops_health()
RETURNS TABLE (
  webhooks_unprocessed  bigint,
  webhooks_oldest_secs  integer,
  orgs_sending_paused   bigint,
  accepted_today        bigint,
  bounced_hard_today    bigint,
  complained_today      bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    (SELECT count(*) FROM inbound_webhooks WHERE processed_at IS NULL),
    (SELECT coalesce(extract(epoch FROM now() - min(received_at))::integer, 0)
       FROM inbound_webhooks WHERE processed_at IS NULL),
    (SELECT count(*) FROM sending_policies WHERE paused_at IS NOT NULL),
    (SELECT coalesce(sum(accepted), 0) FROM send_reputation_daily WHERE day = (now() AT TIME ZONE 'UTC')::date),
    (SELECT coalesce(sum(bounced_hard), 0) FROM send_reputation_daily WHERE day = (now() AT TIME ZONE 'UTC')::date),
    (SELECT coalesce(sum(complained), 0) FROM send_reputation_daily WHERE day = (now() AT TIME ZONE 'UTC')::date)
$$;
REVOKE ALL ON FUNCTION app_ops_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_ops_health() TO veyra_marketing_app;
