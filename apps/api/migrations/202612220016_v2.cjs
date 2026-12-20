// Additive. Retain all existing preferences, leases and history.
exports.up = async (db) => {
  await db.raw(`
    alter table jarvis_profiles
      add column other_interests text[] not null default '{}' check(cardinality(other_interests)<=12),
      add column background_name varchar(120) references jarvis_backgrounds(name) on delete set null;
    create function jarvis_background_key() returns trigger language plpgsql as $$
    begin
      select case when count(*)=1 then min(name) end into new.background_name
      from jarvis_backgrounds where exists (
        select 1 from unnest(aliases || array[name::text]) as term
        where lower(term)=lower(regexp_replace(trim(new.occupation), '[[:space:]]+', ' ', 'g'))
      );
      return new;
    end $$;
    create trigger jarvis_background_key before insert or update of occupation on jarvis_profiles
      for each row execute function jarvis_background_key();
    alter table jarvis_providers add column tested_at timestamptz, add column test_ok boolean;
    alter table jarvis_plugins add column tested_at timestamptz, add column test_ok boolean;
    create table jarvis_plugin_oauth (
      state_hash text primary key, user_id uuid not null references jarvis_users(id) on delete cascade,
      plugin_id uuid not null references jarvis_plugins(id) on delete cascade,
      verifier text not null, expires_at timestamptz not null,
      unique(user_id, plugin_id)
    );
    alter table jarvis_job_schedules add column requested_by uuid, add column requested_at timestamptz,
      add column heartbeat_at timestamptz, add column request_id uuid, add column attempts integer not null default 0,
      add column retry_at timestamptz;
    alter table jarvis_job_runs add column request_id uuid;
  `);
};

exports.down = async (db) => {
  await db.raw(`
    alter table jarvis_job_runs drop column request_id;
    alter table jarvis_job_schedules drop column requested_by, drop column requested_at,
      drop column heartbeat_at, drop column request_id, drop column attempts, drop column retry_at;
    drop table jarvis_plugin_oauth;
    alter table jarvis_plugins drop column tested_at, drop column test_ok;
    alter table jarvis_providers drop column tested_at, drop column test_ok;
    drop trigger jarvis_background_key on jarvis_profiles;
    drop function jarvis_background_key();
    alter table jarvis_profiles drop column other_interests, drop column background_name;
  `);
};
