// Existing accounts opt in. A monitor refers to a subscription, never to a copied article or Lapse record.
exports.up = async (db) => {
  await db.raw(`
    -- Retain v7 invalidation for ordinary insights. Monitor alerts use their own opt-in.
    create or replace function jarvis_proactive_dirty() returns trigger language plpgsql as $$
    begin
      if tg_table_name = 'jarvis_preferences' then
        if new.notifications is not distinct from old.notifications and
          new.privacy->'personalization' is not distinct from old.privacy->'personalization' then return new; end if;
        update jarvis_notification_history h set state = 'cancelled', lease_token = null, lease_until = null,
          error_code = 'NO_ACTIVE_PERMISSION', updated_at = clock_timestamp()
          from jarvis_notifications n where n.id = h.notification_id and h.user_id = new.user_id and h.state in ('queued','sending')
          and ((new.notifications->'push') is distinct from 'true'::jsonb or new.privacy->'personalization' = 'false'::jsonb
            or (n.kind = 'briefing' and (new.notifications->'briefing') is distinct from 'true'::jsonb)
            or (n.kind = 'radar' and (new.notifications->'radarAlerts') is distinct from 'true'::jsonb)
            or (n.kind = 'insight' and (new.notifications->(case
              when n.evidence->>'kind'='monitor' and n.evidence->>'source'='lapse' then 'reminders'
              when n.evidence->>'kind'='monitor' then 'radarAlerts'
              else 'personalInsights' end)) is distinct from 'true'::jsonb));
      elsif new.timezone is not distinct from old.timezone and new.onboarded_at is not distinct from old.onboarded_at then
        return new;
      end if;
      insert into jarvis_proactive_state(user_id, next_briefing_at, next_alert_at)
        values (new.user_id, clock_timestamp(), clock_timestamp())
        on conflict(user_id) do update set revision = gen_random_uuid(),
          next_briefing_at = clock_timestamp(), next_alert_at = clock_timestamp(), updated_at = clock_timestamp();
      return new;
    end $$;
    create table jarvis_automations (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references jarvis_users(id) on delete cascade,
      kind text not null check(kind in ('topic','lapse')),
      watch_id uuid references jarvis_watchlists(id) on delete cascade,
      check ((kind='topic') = (watch_id is not null)),
      local_time varchar(5) not null check(local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      weekday smallint check(weekday between 0 and 6),
      enabled boolean not null default true,
      next_at timestamptz not null,
      lease uuid,
      lease_until timestamptz,
      created_at timestamptz not null default now()
    );
    create unique index jarvis_monitor_topic on jarvis_automations(user_id,watch_id) where kind='topic';
    create unique index jarvis_monitor_lapse on jarvis_automations(user_id) where kind='lapse';
    create index jarvis_monitors_due on jarvis_automations(next_at) where enabled;
    create table jarvis_automation_runs (
      id uuid primary key default gen_random_uuid(),
      automation_id uuid not null references jarvis_automations(id) on delete cascade,
      execution_id uuid references jarvis_plugin_executions(id) on delete set null,
      local_day varchar(10) not null,
      status text not null check(status in ('running','quiet','notified','muted','failed','permission')),
      attempts integer not null default 1,
      updated_at timestamptz not null default now(),
      unique(automation_id,local_day)
    );
    create function jarvis_recheck_monitors() returns trigger language plpgsql as $fn$
    begin
      update jarvis_automation_runs set status='muted',updated_at=now() where status='running'
        and automation_id in (select id from jarvis_automations where user_id=new.user_id);
      update jarvis_automations set next_at=now(),lease=null,lease_until=null where user_id=new.user_id and enabled;
      return new;
    end $fn$;
    create trigger jarvis_monitor_zone after update of timezone on jarvis_profiles
      for each row when (old.timezone is distinct from new.timezone) execute function jarvis_recheck_monitors();
  `);
};
exports.down = async (db) => {
  await db.raw('lock table jarvis_automations in access exclusive mode');
  if (await db('jarvis_automations').first())
    throw new Error('Preserve monitor history. Roll back the application independently.');
  await db.raw('drop trigger jarvis_monitor_zone on jarvis_profiles');
  await db.raw('drop function jarvis_recheck_monitors()');
  await db.schema.dropTable('jarvis_automation_runs');
  await db.schema.dropTable('jarvis_automations');
};
