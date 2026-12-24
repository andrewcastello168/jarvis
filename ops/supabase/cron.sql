-- Run manually in the reviewed JARVIS Supabase project after migration 202612220016_v2.
-- Enable Supabase Cron, pg_net, Vault, and pgcrypto (in schema extensions).
-- Create Vault secrets jarvis_api_origin and jarvis_cron_secret before running.
-- Use a stable HTTPS API origin with no trailing slash, and 64 hex secret characters.

begin;

create or replace function jarvis.dispatch_v1_job(operation text) returns bigint
language plpgsql set search_path = pg_catalog as $$
declare
  origin text;
  secret text;
  issued_at text := floor(extract(epoch from clock_timestamp()))::bigint::text;
  route text;
begin
  if operation not in ('topics', 'discovery', 'radar', 'proactive', 'notifications', 'cleanup') then
    raise exception 'Unknown JARVIS job';
  end if;
  if not exists (select 1 from jarvis.jarvis_job_schedules
      where name = operation and enabled and (lease_until is null or lease_until <= now())
      and (name = 'topics' or next_at <= now() or (request_id is not null and coalesce(retry_at,now()) <= now()))) then return null; end if;
  route := '/internal/jobs/' || operation;
  select decrypted_secret into strict origin from vault.decrypted_secrets where name = 'jarvis_api_origin';
  select decrypted_secret into strict secret from vault.decrypted_secrets where name = 'jarvis_cron_secret';
  if origin !~ '^https://[a-z0-9.-]+$' or secret !~ '^[[:xdigit:]]{64}$' then
    raise exception 'Invalid JARVIS Cron Vault configuration';
  end if;
  return net.http_post(
    url := origin || route, body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Jarvis-Cron-Timestamp', issued_at,
      'X-Jarvis-Cron-Signature', encode(extensions.hmac(convert_to('POST ' || route || ':' || issued_at, 'UTF8'),
        decode(secret, 'hex'), 'sha256'), 'hex')
    ),
    timeout_milliseconds := 30000
  );
end
$$;
revoke all on function jarvis.dispatch_v1_job(text) from public;

-- Check only queue eligibility here. The API still validates demand and claims leases itself.
-- A cheap SQL check each minute prioritizes new demand and lease recovery.
-- Incomplete coverage becomes eligible two hours after a completed pass. Retries retain checkpoints.
select cron.schedule('jarvis-v1-topics', '* * * * *', $job$
  select jarvis.dispatch_v1_job('topics') where exists (
    select 1 from jarvis.jarvis_job_schedules where name='topics' and (request_id is not null or next_at <= now())
    union all
    select 1 from jarvis.jarvis_topic_jobs j
    join jarvis.jarvis_watchlists w on w.enabled and w.discovery_key is not null
      and ((j.kind = 'coverage' and w.topic_id = j.topic_id)
        or (j.kind = 'resolve' and w.topic_id is null and j.key = 'resolve:' || w.discovery_key))
    join jarvis.jarvis_users u on u.id = w.user_id and u.status = 'active'
    join jarvis.jarvis_preferences p on p.user_id = w.user_id and (p.privacy->'sourceDiscoveryConsent' = 'true'::jsonb
      or (j.kind='coverage' and p.privacy->'sourceDiscoveryConsent' is null
        and exists (select 1 from jarvis.jarvis_profiles cp where cp.user_id=w.user_id and cp.channel_model)))
    where j.next_at <= now()
      and not exists (select 1 from jarvis.jarvis_topics t where t.id = j.topic_id and t.paused)
      and (j.kind <> 'resolve' or not exists (
        select 1 from jarvis.jarvis_profiles pr where pr.user_id = w.user_id and pr.channel_model))
      and (j.state in ('pending', 'retry') or (j.state = 'running' and j.lease_until <= now())
        or (j.kind = 'coverage' and j.state in ('complete', 'unavailable') and j.coverage <> 'covered'
          and j.updated_at <= now() - make_interval(mins => (select minutes from jarvis.jarvis_job_schedules where name = 'topics'))))
  )
$job$);
select cron.schedule('jarvis-v1-discovery', '* * * * *', $$select jarvis.dispatch_v1_job('discovery')$$);
select cron.schedule('jarvis-v1-radar', '* * * * *', $$select jarvis.dispatch_v1_job('radar')$$);
select cron.schedule('jarvis-v1-proactive', '* * * * *', $job$
  select jarvis.dispatch_v1_job('proactive') where exists (
    select 1 from jarvis.jarvis_job_schedules where name='proactive' and (request_id is not null
      or heartbeat_at is null or heartbeat_at <= now() - interval '2 minutes')
    union all
    select 1 from jarvis.jarvis_automations where enabled and next_at <= now()
    union all
    select 1 from jarvis.jarvis_proactive_state where next_briefing_at <= now() or next_alert_at <= now()
  )
$job$);
select cron.schedule('jarvis-v1-notifications', '* * * * *', $job$
  select jarvis.dispatch_v1_job('notifications') where exists (
    select 1 from jarvis.jarvis_job_schedules where name='notifications' and (request_id is not null
      or heartbeat_at is null or heartbeat_at <= now() - interval '2 minutes')
    union all
    select 1 from jarvis.jarvis_notification_history where (state in ('queued', 'submitted') and next_at <= now())
      or (state = 'sending' and lease_until <= now())
  )
$job$);
select cron.schedule('jarvis-v1-cleanup', '* * * * *', $$select jarvis.dispatch_v1_job('cleanup')$$);

commit;
