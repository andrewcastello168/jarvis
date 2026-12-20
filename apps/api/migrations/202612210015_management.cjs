exports.up = async db => {
  await db.raw(`
    alter table jarvis_users
      add column role text not null default 'user' check (role in ('user','admin','owner')),
      add column ai_access text not null default 'managed' check (ai_access in ('managed','disabled','byok')),
      add column ai_requests integer check (ai_requests >= 0),
      add column ai_tokens integer check (ai_tokens >= 0),
      add column personal_key text, add column personal_provider text;
    create unique index jarvis_one_owner on jarvis_users(role) where role = 'owner';
    create table jarvis_system (
      singleton boolean primary key default true check (singleton),
      owner_id uuid unique references jarvis_users(id) on delete restrict,
      settings jsonb not null default '{}', routes jsonb not null default '{}', version integer not null default 0
    );
    insert into jarvis_system default values;
    create function jarvis_protect_owner() returns trigger language plpgsql as $$
    begin
      if tg_op <> 'DELETE' and new.role = 'owner' and not exists (
        select 1 from jarvis_system where singleton and owner_id = new.id
      ) then raise exception 'Owner provisioning required'; end if;
      if tg_op <> 'INSERT' and old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active' or new.id <> old.id)
      then raise exception 'Protected owner'; end if;
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end $$;
    create trigger jarvis_protect_owner before insert or update or delete on jarvis_users for each row execute function jarvis_protect_owner();
    alter table jarvis_topics add column paused boolean not null default false;
    alter table jarvis_providers add column credential text, add column managed boolean not null default false;
    alter table jarvis_token_usage add column access_mode text not null default 'managed',
      add column token_reservation integer not null default 0;
    create table jarvis_admin_audit (
      id bigint generated always as identity primary key, occurred_at timestamptz not null default now(),
      actor_id uuid not null, action text not null, target text not null, detail jsonb not null default '{}'
    );
    create index jarvis_audit_time on jarvis_admin_audit(occurred_at desc);
    create table jarvis_job_schedules (
      name text primary key, enabled boolean not null default true,
      minutes integer not null check(minutes between 1 and 10080),
      next_at timestamptz not null default now(), lease uuid, lease_until timestamptz,
      check(name not in ('proactive','notifications') or minutes = 1)
    );
    insert into jarvis_job_schedules(name,minutes) values
      ('topics',120),('discovery',60),('radar',60),('proactive',1),('notifications',1),('cleanup',1440);
    create table jarvis_job_runs (
      id uuid primary key, name text not null references jarvis_job_schedules(name), actor_id uuid,
      started_at timestamptz not null default now(), finished_at timestamptz, status text not null, details jsonb not null default '{}'
    );
    create index jarvis_job_runs_time on jarvis_job_runs(name,started_at desc);
  `);
  // Preserve the existing cleanup implementation, including protected references and dry-run locks.
  const { rows } = await db.raw("select pg_get_functiondef('jarvis_cleanup(boolean,integer)'::regprocedure) as ddl");
  const ddl = rows[0].ddl.replaceAll("as_of - interval '7 days'\n            and not", "as_of - make_interval(days => coalesce((select (settings->>'retention')::int from jarvis_system),7))\n            and not");
  if (ddl === rows[0].ddl) throw new Error('Review article retention policy before upgrading');
  await db.raw(ddl);
};

exports.down = async () => { throw new Error('Owner provisioning and audit history are forward-only.'); };
