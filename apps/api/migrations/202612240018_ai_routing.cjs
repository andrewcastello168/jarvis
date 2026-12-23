// Historical reservations remain independent. Never correlate old rows by timestamp or user input.
exports.up = async (db) => {
  await db.raw(`
    alter table jarvis_providers add column catalog jsonb not null default '[]', add column synced_at timestamptz;
    alter table jarvis_token_usage
      add column trace_id uuid,
      add column attempt integer not null default 1,
      add column fallback_reason text,
      add column probe_route text,
      add column exchanges jsonb not null default '[]';
    create unique index jarvis_trace_order on jarvis_token_usage(trace_id, attempt) where trace_id is not null;
    create index jarvis_latest_probe on jarvis_token_usage(provider_key, model_id, created_at desc)
      where purpose='provider_probe' and not simulated;
    update jarvis_system s set version=version+1, routes=(
      select jsonb_object_agg(key,case when value->'fallback' is not null
        then (value-'fallback') || jsonb_build_object('fallbacks', jsonb_build_array(value->'fallback'))
        else value end) from jsonb_each(s.routes)
    ) where exists (select 1 from jsonb_each(s.routes) where value->'fallback' is not null);
  `);
};

exports.down = async () => {
  throw new Error('Ordered routing and historical execution traces require a forward migration.');
};
