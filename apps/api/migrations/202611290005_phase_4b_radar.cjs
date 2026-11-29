function timestamps(table, knex) {
  table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
}
function owner(table) {
  table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
}

exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_feed', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.uuid('article_id').notNullable().references('id').inTable('jarvis_articles').onDelete('CASCADE');
    table.smallint('score').notNullable();
    table.string('explanation', 180).notNullable();
    table.string('recommendation_type', 12).notNullable();
    table.string('method', 12).notNullable();
    table.string('policy_version', 40).notNullable();
    table.string('provider_key', 40).nullable();
    table.string('model_id', 160).nullable();
    table.foreign(['provider_key', 'model_id']).references(['provider_key', 'model_id']).inTable('jarvis_models');
    table.string('context_fingerprint', 64).notNullable();
    table.string('article_fingerprint', 64).notNullable();
    table.timestamp('ranked_at', { useTz: true }).notNullable();
    table.timestamp('seen_at', { useTz: true }).nullable();
    table.timestamp('expires_at', { useTz: true }).notNullable();
    timestamps(table, knex);
    table.unique(['user_id', 'article_id']);
    table.index(['user_id', 'expires_at']);
    table.index(['article_id']);
    table.check("score between 0 and 100 and recommendation_type in ('direct','related','exploration')");
    table.check("method in ('heuristic','ai','mock') and (method = 'heuristic') = (provider_key is null) and (provider_key is null) = (model_id is null)");
  });
  await knex.raw('create index jarvis_feed_rank on jarvis_feed (user_id, score desc, ranked_at desc, article_id)');
  await knex.schema.createTable('jarvis_feedback', table => {
    owner(table);
    table.uuid('article_id').notNullable().references('id').inTable('jarvis_articles').onDelete('CASCADE');
    table.smallint('vote').nullable();
    table.timestamp('bookmarked_at', { useTz: true }).nullable();
    table.timestamp('dismissed_at', { useTz: true }).nullable();
    timestamps(table, knex);
    table.primary(['user_id', 'article_id']);
    table.index(['article_id']);
    table.index(['user_id', 'updated_at']);
    table.check('vote is null or vote in (-1, 1)');
  });
  await knex.raw('create index jarvis_saved_articles on jarvis_feedback (user_id, bookmarked_at desc, article_id) where bookmarked_at is not null');
  await knex.schema.createTable('jarvis_watchlists', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.string('topic', 80).nullable();
    table.string('normalized_topic', 240).nullable();
    table.uuid('source_id').nullable().references('id').inTable('jarvis_sources').onDelete('CASCADE');
    table.smallint('priority').notNullable().defaultTo(3);
    table.boolean('enabled').notNullable().defaultTo(true);
    timestamps(table, knex);
    table.unique(['user_id', 'normalized_topic']);
    table.unique(['user_id', 'source_id']);
    table.index(['user_id', 'enabled', 'priority']);
    table.index(['source_id']);
    table.check('priority between 1 and 5');
    table.check("(source_id is null) <> (topic is null) and (topic is null) = (normalized_topic is null) and (topic is null or length(trim(topic)) > 0)");
  });
  await knex.schema.createTable('jarvis_radar_state', table => {
    owner(table);
    table.primary(['user_id']);
    table.uuid('revision').notNullable().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('input_revision').nullable();
    table.uuid('last_revision').nullable();
    table.string('last_context_fingerprint', 64).nullable();
    table.string('last_policy_version', 40).nullable();
    table.timestamp('last_collection_at', { useTz: true }).nullable();
    table.uuid('lease_id').nullable();
    table.timestamp('lease_until', { useTz: true }).nullable();
    table.timestamp('next_run_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('requested_at', { useTz: true }).nullable();
    table.timestamp('last_ranked_at', { useTz: true }).nullable();
    table.date('run_day').nullable();
    table.smallint('runs_today').notNullable().defaultTo(0);
    table.string('last_outcome', 20).nullable();
    table.jsonb('evaluations').notNullable().defaultTo('[]');
    table.index(['next_run_at', 'user_id']);
    table.check('(lease_id is null) = (lease_until is null)');
    table.check("jsonb_typeof(evaluations) = 'array' and jsonb_array_length(evaluations) <= 6000");
  });

  await knex.raw("create index jarvis_radar_article_words on jarvis_articles using gin (to_tsvector('simple', normalize(lower(title || ' ' || excerpt), NFKC)))");
  await knex.raw('create index jarvis_radar_article_attribution on jarvis_articles using gin (attribution_ids)');
  await knex.raw('create index jarvis_radar_article_updated on jarvis_articles (updated_at desc)');

  await knex.raw(`
    create function jarvis_radar_changed() returns trigger language plpgsql set search_path from current as $$
    declare owner_id uuid;
    begin
      if TG_TABLE_NAME = 'jarvis_feedback' then
        if TG_OP = 'INSERT' and new.vote is null and new.dismissed_at is null then return null; end if;
        if TG_OP = 'UPDATE' and old.vote is not distinct from new.vote
          and old.dismissed_at is not distinct from new.dismissed_at then return null; end if;
      end if;
      if TG_OP = 'DELETE' then owner_id := old.user_id; else owner_id := new.user_id; end if;
      if TG_TABLE_NAME = 'jarvis_preferences' and TG_OP = 'UPDATE' then
        if old.privacy->'personalization' is not distinct from new.privacy->'personalization'
           and old.privacy->'radarAiConsent' is not distinct from new.privacy->'radarAiConsent'
           and old.discovery->'explore' is not distinct from new.discovery->'explore' then return null; end if;
      end if;
      insert into jarvis_radar_state (user_id) select id from jarvis_users where id = owner_id
        on conflict (user_id) do update set revision = gen_random_uuid(), next_run_at = clock_timestamp();
      if TG_TABLE_NAME = 'jarvis_preferences' and TG_OP = 'UPDATE' then
        if new.privacy->'personalization' = 'false'::jsonb then
          delete from jarvis_feed where user_id = owner_id;
        elsif new.privacy->'radarAiConsent' is distinct from 'true'::jsonb then
          delete from jarvis_feed where user_id = owner_id and method <> 'heuristic';
        end if;
      end if;
      return null;
    end
    $$;
  `);
  for (const name of ['interests', 'goals', 'projects', 'memories', 'watchlists', 'feedback', 'preferences']) {
    await knex.raw('create trigger jarvis_radar_revision after insert or update or delete on ?? for each row execute function jarvis_radar_changed()', ['jarvis_' + name]);
  }
  await knex.raw('create trigger jarvis_radar_language after update of language on jarvis_profiles for each row when (old.language is distinct from new.language) execute function jarvis_radar_changed()');
};

exports.down = async function down(knex) {
  for (const name of ['interests', 'goals', 'projects', 'memories', 'watchlists', 'feedback', 'preferences']) {
    await knex.raw('drop trigger jarvis_radar_revision on ??', ['jarvis_' + name]);
  }
  await knex.raw('drop trigger jarvis_radar_language on jarvis_profiles');
  await knex.raw('drop function jarvis_radar_changed()');
  for (const index of ['words', 'attribution', 'updated']) await knex.raw('drop index ??', ['jarvis_radar_article_' + index]);
  for (const table of ['radar_state', 'watchlists', 'feedback', 'feed']) await knex.schema.dropTable('jarvis_' + table);
};
