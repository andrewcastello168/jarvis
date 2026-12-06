exports.up = async function (db) {
  await db.schema.createTable('jarvis_proactive_policy', table => {
    table.boolean('singleton').primary().defaultTo(true);
    table.time('briefing_local_time').notNullable().defaultTo('07:00');
    table.check('singleton and extract(second from briefing_local_time) = 0 and briefing_local_time < time \'24:00\'');
  });
  await db('jarvis_proactive_policy').insert({ singleton: true });
  await db.schema.alterTable('jarvis_briefings', table => {
    table.smallint('generation_attempts').notNullable().defaultTo(0);
  });
  await db.schema.alterTable('jarvis_radar_state', table => {
    table.date('ai_run_day').nullable();
    table.smallint('ai_runs_today').notNullable().defaultTo(0);
    table.timestamp('next_ai_at', { useTz: true }).notNullable().defaultTo(db.fn.now());
    table.string('last_candidates_fingerprint', 64).nullable();
    table.index(['next_ai_at', 'user_id']);
  });
  await db.schema.createTable('jarvis_article_tombstones', table => {
    table.string('identity_key', 64).primary();
    table.timestamp('expires_at', { useTz: true }).notNullable().index();
  });
  await db.raw(`
    create index jarvis_saved_article_reference on jarvis_feedback (article_id) where bookmarked_at is not null;
    create index jarvis_expiring_feed on jarvis_feed (expires_at, id);
    create index jarvis_briefing_article_references on jarvis_briefings using gin (content jsonb_path_ops);
    create index jarvis_notification_article_evidence on jarvis_notifications using gin (evidence jsonb_path_ops);
    create index jarvis_notification_related_articles on jarvis_notifications using gin (related_articles);

    create function jarvis_briefing_policy_changed() returns trigger language plpgsql set search_path from current as $$
    begin
      update jarvis_proactive_state set revision = gen_random_uuid(), next_briefing_at = clock_timestamp()
        where next_briefing_at is not null;
      return new;
    end
    $$;
    create trigger jarvis_briefing_policy_changed after update of briefing_local_time on jarvis_proactive_policy
      for each row when (old.briefing_local_time is distinct from new.briefing_local_time)
      execute procedure jarvis_briefing_policy_changed();

    update jarvis_proactive_state set revision = gen_random_uuid(), next_briefing_at = clock_timestamp()
      where next_briefing_at is not null;
    update jarvis_feed f set expires_at = least(f.expires_at, f.ranked_at + interval '7 days',
      coalesce(a.published_at, a.fetched_at) + interval '7 days')
      from jarvis_articles a where a.id = f.article_id and
      f.expires_at > least(f.ranked_at + interval '7 days', coalesce(a.published_at, a.fetched_at) + interval '7 days');

    create function jarvis_article_retained(article uuid, as_of timestamptz) returns boolean
      language sql stable set search_path from current as $$
      select exists (select 1 from jarvis_feedback f where f.article_id = article and f.bookmarked_at is not null)
        or exists (select 1 from jarvis_briefings b where b.expires_at > as_of
          and (b.content @> jsonb_build_object('articles', jsonb_build_array(jsonb_build_object('id', article)))
            or b.content @> jsonb_build_object('insight', jsonb_build_object('articleId', article))))
        or exists (select 1 from jarvis_notifications n where n.expires_at > as_of
          and (n.article_id = article or n.related_articles @> array[article]
            or n.evidence @> jsonb_build_object('articleId', article)))
    $$;

    create function jarvis_cleanup(dry_run boolean default true, batch_size integer default 250)
      returns jsonb language plpgsql set search_path from current as $$
    declare
      as_of timestamptz := clock_timestamp();
      cap integer := greatest(1, least(coalesce(batch_size, 250), 1000));
      report jsonb := '{}'::jsonb;
      item record;
      affected integer;
      expired_articles uuid[];
    begin
      -- Serialize cleanup with article writes, and delay it if a bookmark or event is being committed.
      if not dry_run and (not pg_try_advisory_xact_lock(4849158, 81)
        or not pg_try_advisory_xact_lock(4849158, 42)) then
        return jsonb_build_object('busy', true);
      end if;
      for item in select * from (values
        ('jarvis_feed', 'id', 'expires_at', as_of),
        ('jarvis_notifications', 'id', 'expires_at', as_of),
        ('jarvis_briefings', 'id', 'expires_at', as_of),
        ('jarvis_notification_history', 'id', 'created_at', as_of - interval '30 days'),
        ('jarvis_devices', 'id', 'revoked_at', as_of - interval '90 days'),
        ('jarvis_polling_logs', 'id', 'completed_at', as_of - interval '7 days'),
        ('jarvis_web_search_usage', 'request_id', 'created_at', as_of - interval '30 days'),
        ('jarvis_article_tombstones', 'identity_key', 'expires_at', as_of)
      ) as tasks(table_name, row_key, age_column, cutoff)
      loop
        if dry_run then
          execute format('select count(*) from (select 1 from %I where %I <= $1 limit $2) candidates',
            item.table_name, item.age_column) into affected using item.cutoff, cap;
        else
          execute format('delete from %I where %I in (select %I from %I where %I <= $1
            order by %I, %I limit $2 for update skip locked)',
            item.table_name, item.row_key, item.row_key, item.table_name, item.age_column, item.age_column, item.row_key)
            using item.cutoff, cap;
          get diagnostics affected = row_count;
        end if;
        report := report || jsonb_build_object(item.table_name, affected);
      end loop;

      if dry_run then
        select count(*) into affected from (select 1 from jarvis_articles a
          where coalesce(a.published_at, a.fetched_at) <= as_of - interval '7 days'
            and not jarvis_article_retained(a.id, as_of) limit cap) candidates;
      else
        select array(select id from jarvis_articles a
          where coalesce(a.published_at, a.fetched_at) <= as_of - interval '7 days'
            and not jarvis_article_retained(a.id, as_of)
          order by coalesce(a.published_at, a.fetched_at), id limit cap
          for update skip locked) into expired_articles;

        with removed as (
          delete from jarvis_articles a where a.id = any(expired_articles)
            and not jarvis_article_retained(a.id, as_of) returning identity_keys
        ), remember as (
          insert into jarvis_article_tombstones(identity_key, expires_at)
          select distinct unnest(identity_keys), as_of + interval '30 days' from removed
          on conflict (identity_key) do update set expires_at = greatest(jarvis_article_tombstones.expires_at, excluded.expires_at)
        )
        select count(*) into affected from removed;
      end if;
      return report || jsonb_build_object('jarvis_articles', affected, 'dry_run', dry_run, 'batch_limit', cap);
    end
    $$;
    revoke execute on function jarvis_cleanup(boolean, integer) from public;
    revoke execute on function jarvis_article_retained(uuid, timestamptz) from public;
  `);
};

exports.down = async function () {
  throw new Error('V1 production retention is forward-only.');
};
