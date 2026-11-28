function timestamps(table, knex) {
  table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
}

exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_sources', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('name', 120).notNullable();
    table.text('description').notNullable().defaultTo('');
    table.text('endpoint_url').notNullable().unique();
    table.string('endpoint_host', 253).notNullable();
    table.text('website_url').nullable();
    table.string('connector', 20).notNullable();
    table.string('external_id', 512).nullable();
    table.specificType('topics', 'text[]').notNullable().defaultTo('{}');
    table.string('language', 35).nullable();
    table.boolean('allow_full_content').notNullable().defaultTo(false);
    table.integer('poll_interval_seconds').notNullable();
    table.timestamp('next_poll_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('last_poll_at', { useTz: true }).nullable();
    table.timestamp('last_successful_poll_at', { useTz: true }).nullable();
    table.timestamp('host_retry_until', { useTz: true }).nullable();
    table.integer('consecutive_failures').notNullable().defaultTo(0);
    table.string('http_etag', 255).nullable();
    table.string('http_last_modified', 60).nullable();
    table.uuid('lease_owner').nullable();
    table.uuid('lease_token').nullable();
    table.timestamp('lease_expires_at', { useTz: true }).nullable();
    table.string('status', 12).notNullable().defaultTo('active');
    table.string('discovery_origin', 16).notNullable().defaultTo('operator');
    timestamps(table, knex);
    table.check("connector in ('rss','atom')");
    table.check("status in ('active','disabled') and discovery_origin = 'operator'");
    table.check('poll_interval_seconds between 60 and 86400 and consecutive_failures >= 0');
    table.check('(lease_owner is null) = (lease_token is null) and (lease_token is null) = (lease_expires_at is null)');
    table.index(['endpoint_host', 'last_poll_at']);
  });
  await knex.raw("create index jarvis_sources_due on jarvis_sources (next_poll_at, id) where status = 'active'");
  await knex.schema.createTable('jarvis_articles', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('source_id').notNullable().references('id').inTable('jarvis_sources').onDelete('RESTRICT');
    table.string('external_id', 512).nullable();
    table.text('canonical_url').notNullable().unique();
    table.string('title', 300).notNullable();
    table.text('excerpt').notNullable().defaultTo('');
    table.text('content').nullable();
    table.string('author', 160).nullable();
    table.jsonb('image').nullable();
    table.string('fingerprint', 64).nullable();
    table.specificType('identity_keys', 'text[]').notNullable();
    table.specificType('attribution_ids', 'uuid[]').notNullable();
    table.specificType('topics', 'text[]').notNullable().defaultTo('{}');
    table.string('language', 35).nullable();
    table.timestamp('published_at', { useTz: true }).nullable();
    table.timestamp('fetched_at', { useTz: true }).notNullable();
    timestamps(table, knex);
    table.check('cardinality(identity_keys) between 1 and 64 and cardinality(attribution_ids) between 1 and 32');
    table.check('source_id = any(attribution_ids)');
    table.index(['source_id', 'published_at']);
  });
  await knex.raw('create unique index jarvis_article_external on jarvis_articles (source_id, external_id) where external_id is not null');
  await knex.raw('create unique index jarvis_article_fingerprint on jarvis_articles (source_id, fingerprint) where fingerprint is not null');
  await knex.raw('create index jarvis_article_identity on jarvis_articles using gin (identity_keys)');
  await knex.raw('create index jarvis_article_topics on jarvis_articles using gin (topics)');
  await knex.raw('create index jarvis_article_latest on jarvis_articles ((coalesce(published_at, fetched_at)) desc, id desc)');

  await knex.schema.createTable('jarvis_polling_logs', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('source_id').notNullable().references('id').inTable('jarvis_sources').onDelete('CASCADE');
    table.uuid('attempt_id').notNullable().unique();
    table.string('outcome', 16).notNullable();
    table.smallint('http_status').nullable();
    for (const column of ['fetched_items', 'new_articles', 'duplicates', 'skipped_items', 'duration_ms']) {
      table.integer(column).notNullable().defaultTo(0);
    }
    table.string('error_code', 32).nullable();
    table.string('error_message', 160).nullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('completed_at', { useTz: true }).nullable();
    table.check("outcome in ('running','success','not_modified','failed','lease_expired','cancelled')");
    table.check("(outcome = 'running') = (completed_at is null)");
    table.index(['source_id', 'started_at']);
    table.index(['completed_at']);
  });
};

exports.down = async function down(knex) {
  for (const table of ['polling_logs', 'articles', 'sources']) await knex.schema.dropTable('jarvis_' + table);
};
