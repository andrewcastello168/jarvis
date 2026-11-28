exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_providers', table => {
    table.string('key', 32).primary();
    table.string('name', 80).notNullable();
    table.string('secret_ref', 128).nullable();
    table.boolean('enabled').notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('jarvis_models', table => {
    table.string('provider_key', 32).notNullable().references('key').inTable('jarvis_providers');
    table.string('model_id', 160).notNullable();
    table.primary(['provider_key', 'model_id']);
    table.string('name', 80).notNullable();
    table.boolean('enabled').notNullable();
    table.jsonb('capabilities').notNullable();
    table.integer('max_input_tokens').notNullable().checkPositive();
    table.integer('max_output_tokens').notNullable().checkPositive();
    table.integer('timeout_ms').notNullable().checkPositive();
    table.bigInteger('input_price_micros_per_million').notNullable();
    table.bigInteger('output_price_micros_per_million').notNullable();
    table.bigInteger('cached_price_micros_per_million').nullable();
    table.check('input_price_micros_per_million >= 0 and output_price_micros_per_million >= 0 and cached_price_micros_per_million >= 0');
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('jarvis_budgets', table => {
    table.string('scope_key', 36).notNullable();
    table.uuid('user_id').nullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
    table.string('period', 8).notNullable();
    table.primary(['scope_key', 'period']);
    table.bigInteger('limit_micros').notNullable();
    table.check("scope_key = coalesce(user_id::text, 'application')");
    table.check("period in ('daily', 'monthly')");
    table.check('limit_micros >= 0');
    table.index(['user_id']);
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('jarvis_token_usage', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('request_id').notNullable();
    table.uuid('user_id').nullable().references('id').inTable('jarvis_users').onDelete('SET NULL');
    table.string('provider_key', 32).notNullable().references('key').inTable('jarvis_providers');
    table.string('model_id', 160).notNullable();
    table.foreign(['provider_key', 'model_id']).references(['provider_key', 'model_id']).inTable('jarvis_models');
    table.string('purpose', 32).notNullable();
    table.boolean('simulated').notNullable();
    table.integer('input_tokens').nullable();
    table.integer('output_tokens').nullable();
    table.integer('cached_tokens').nullable();
    table.bigInteger('reserved_micros').notNullable();
    table.bigInteger('charged_micros').notNullable();
    table.string('cost_kind', 12).notNullable();
    table.string('status', 12).notNullable();
    table.string('error_code', 40).nullable();
    table.timestamp('lease_until', { useTz: true }).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.unique(['user_id', 'request_id']);
    table.index(['user_id', 'created_at']);
    table.index(['simulated', 'created_at']);
    table.index(['status', 'lease_until']);
    table.index(['provider_key', 'model_id']);
    table.check("purpose in ('assistant_chat', 'memory_extraction', 'article_classification', 'radar_scoring', 'daily_briefing', 'complex_reasoning')");
    table.check("status in ('reserved', 'completed', 'failed', 'cancelled', 'timed_out', 'unknown')");
    table.check("cost_kind in ('reserved', 'estimated', 'confirmed', 'held', 'none')");
    table.check('reserved_micros >= 0 and charged_micros >= 0');
    table.check('input_tokens >= 0 and output_tokens >= 0 and cached_tokens >= 0 and cached_tokens <= input_tokens');
  });
};

exports.down = async function down(knex) {
  for (const name of ['token_usage', 'budgets', 'models', 'providers']) {
    await knex.schema.dropTable(`jarvis_${name}`);
  }
};
