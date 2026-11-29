const previousPurposes = "'assistant_chat','memory_extraction','article_classification','radar_scoring','daily_briefing','complex_reasoning'";
function stamps(table, knex) {
  for (const name of ['created_at', 'updated_at']) table.timestamp(name, { useTz: true }).notNullable().defaultTo(knex.fn.now());
}

async function replaceCheck(knex, table, column, name, expression) {
  const checks = await knex.raw("select conname from pg_constraint where conrelid = ?::regclass and contype = 'c' and pg_get_constraintdef(oid) like ?", [table, '%' + column + '%']);
  for (const row of checks.rows) await knex.raw('alter table ?? drop constraint ??', [table, row.conname]);
  await knex.raw('alter table ?? add constraint ?? check (' + expression + ')', [table, name]);
}

exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_topics', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('name', 80).notNullable();
    table.string('normalized_name', 160).notNullable().unique();
    table.string('description', 280).notNullable().defaultTo('');
    table.specificType('keywords', 'text[]').notNullable().defaultTo('{}');
    table.jsonb('facets').notNullable().defaultTo('[]');
    table.string('language', 8).nullable();
    table.string('resolution_status', 16).notNullable().defaultTo('public');
    table.string('expansion_status', 16).notNullable().defaultTo('pending');
    table.integer('expansion_version').notNullable().defaultTo(0);
    table.timestamp('expanded_at', { useTz: true }).nullable();
    stamps(table, knex);
    table.check("resolution_status = 'public' and expansion_status in ('pending','expanded','limited')");
    table.check("cardinality(keywords) <= 12 and jsonb_typeof(facets) = 'array' and jsonb_array_length(facets) <= 6");
  });
  await knex.schema.createTable('jarvis_topic_aliases', table => {
    table.string('normalized_alias', 160).primary();
    table.string('label', 80).notNullable();
    table.uuid('topic_id').notNullable().references('id').inTable('jarvis_topics').onDelete('CASCADE');
    table.string('origin', 16).notNullable();
    stamps(table, knex);
    table.index(['topic_id']);
    table.check("origin in ('canonical','verified','operator')");
  });
  await knex.raw("create index jarvis_topic_alias_words on jarvis_topic_aliases using gin (to_tsvector('simple', normalized_alias))");
  await knex.schema.alterTable('jarvis_watchlists', table => {
    table.uuid('topic_id').nullable().references('id').inTable('jarvis_topics').onDelete('SET NULL');
    table.string('discovery_key', 160).nullable();
    table.index(['topic_id', 'enabled']);
    table.index(['discovery_key', 'enabled']);
    table.check('source_id is null or (topic_id is null and discovery_key is null)', [], 'jarvis_watchlists_topic_exclusive');
  });
  await knex.raw('create unique index jarvis_watchlists_active_topic on jarvis_watchlists (user_id, topic_id) where enabled and topic_id is not null');
  await knex.schema.createTable('jarvis_topic_sources', table => {
    table.uuid('topic_id').notNullable().references('id').inTable('jarvis_topics').onDelete('CASCADE');
    table.uuid('source_id').notNullable().references('id').inTable('jarvis_sources').onDelete('CASCADE');
    table.string('status', 12).notNullable().defaultTo('active');
    table.smallint('score').notNullable();
    table.specificType('facets', 'text[]').notNullable();
    table.specificType('evidence', 'text[]').notNullable();
    table.string('origin', 16).notNullable();
    table.timestamp('validated_at', { useTz: true }).notNullable();
    stamps(table, knex);
    table.primary(['topic_id', 'source_id']);
    table.index(['source_id', 'status']);
    table.check("score between 0 and 100 and status in ('active','rejected') and origin in ('reuse','discovery','operator')");
  });
  await knex.schema.createTable('jarvis_topic_jobs', table => {
    table.string('key', 176).primary();
    table.string('kind', 10).notNullable();
    table.string('label', 80).nullable();
    table.uuid('topic_id').nullable().references('id').inTable('jarvis_topics').onDelete('CASCADE');
    table.uuid('requested_by').nullable().references('id').inTable('jarvis_users').onDelete('SET NULL');
    table.uuid('revision').notNullable().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('lease_token').nullable();
    table.timestamp('lease_until', { useTz: true }).nullable();
    table.timestamp('next_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.string('state', 16).notNullable().defaultTo('pending');
    table.string('coverage', 16).notNullable().defaultTo('unknown');
    table.smallint('failures').notNullable().defaultTo(0);
    table.jsonb('checkpoints').notNullable().defaultTo('{}');
    table.jsonb('review').notNullable().defaultTo('[]');
    table.specificType('choices', 'uuid[]').notNullable().defaultTo('{}');
    table.string('outbound_host', 253).nullable();
    table.timestamp('outbound_until', { useTz: true }).nullable();
    table.jsonb('history').notNullable().defaultTo('[]');
    stamps(table, knex);
    table.index(['state', 'next_at']);
    table.index(['outbound_host', 'outbound_until']);
    table.index(['requested_by', 'kind']);
    table.check("kind in ('resolve','coverage') and (kind <> 'coverage' or topic_id is not null)");
    table.check("state in ('pending','running','complete','ambiguous','review','unavailable','failed','retry')");
    table.check("coverage in ('unknown','missing','partial','covered') and (lease_token is null) = (lease_until is null)");
    table.check("jsonb_array_length(history) <= 12 and jsonb_array_length(review) <= 8 and cardinality(choices) <= 6");
  });
  await knex.schema.createTable('jarvis_web_search_usage', table => {
    table.uuid('request_id').primary();
    table.uuid('user_id').nullable().references('id').inTable('jarvis_users').onDelete('SET NULL');
    table.uuid('topic_id').nullable().references('id').inTable('jarvis_topics').onDelete('SET NULL');
    table.string('provider', 12).notNullable();
    table.string('status', 12).notNullable().defaultTo('reserved');
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.index(['provider', 'created_at']);
    table.index(['user_id', 'created_at']);
    table.check("provider in ('brave','mock') and status in ('reserved','complete','unknown')");
  });
  await knex.raw("create index jarvis_topic_source_words on jarvis_sources using gin (to_tsvector('simple', name || ' ' || description))");
  await replaceCheck(knex, 'jarvis_sources', 'discovery_origin', 'jarvis_sources_origin', "status in ('active','disabled') and discovery_origin in ('operator','automatic')");
  await replaceCheck(knex, 'jarvis_token_usage', 'purpose', 'jarvis_token_usage_purpose', "purpose in (" + previousPurposes + ",'topic_resolution','topic_expansion','topic_source_relevance')");
};

exports.down = async function down(knex) {
  await knex.raw("update jarvis_sources set discovery_origin = 'operator' where discovery_origin = 'automatic'");
  await replaceCheck(knex, 'jarvis_sources', 'discovery_origin', 'jarvis_sources_origin', "status in ('active','disabled') and discovery_origin = 'operator'");
  // Retain historical spend rows while rolling back the feature and its accepted purposes.
  await knex.raw("update jarvis_token_usage set purpose = 'article_classification' where purpose in ('topic_resolution','topic_expansion','topic_source_relevance')");
  await replaceCheck(knex, 'jarvis_token_usage', 'purpose', 'jarvis_token_usage_purpose', 'purpose in (' + previousPurposes + ')');
  await knex.raw('drop index jarvis_topic_source_words');
  for (const name of ['jarvis_web_search_usage', 'jarvis_topic_jobs', 'jarvis_topic_sources']) await knex.schema.dropTable(name);
  await knex.raw('drop index jarvis_watchlists_active_topic');
  await knex.schema.alterTable('jarvis_watchlists', table => {
    table.dropChecks('jarvis_watchlists_topic_exclusive');
    table.dropColumns('topic_id', 'discovery_key');
  });
  await knex.schema.dropTable('jarvis_topic_aliases');
  await knex.schema.dropTable('jarvis_topics');
};
