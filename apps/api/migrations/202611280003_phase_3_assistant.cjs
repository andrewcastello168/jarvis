function privateRow(table, knex) {
  table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
  table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
  table.unique(['user_id', 'id']);
  table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
}

exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_projects', table => {
    privateRow(table, knex);
    table.string('title', 120).notNullable();
    table.text('summary').notNullable().defaultTo('');
    table.string('status', 12).notNullable().defaultTo('active');
    table.date('target_date').nullable();
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.check("status in ('active','paused','completed','archived')");
    table.index(['user_id', 'status', 'updated_at']);
  });
  await knex.schema.createTable('jarvis_conversations', table => {
    privateRow(table, knex);
    table.string('title', 120).notNullable().defaultTo('New conversation');
    table.string('channel', 8).notNullable().defaultTo('text');
    table.timestamp('archived_at', { useTz: true }).nullable();
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('last_activity_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.check("channel in ('text','voice')");
    table.index(['user_id', 'last_activity_at', 'id']);
  });
  await knex.schema.createTable('jarvis_messages', table => {
    privateRow(table, knex);
    table.uuid('conversation_id').notNullable();
    table.foreign(['user_id', 'conversation_id']).references(['user_id', 'id']).inTable('jarvis_conversations').onDelete('CASCADE');
    table.integer('sequence').notNullable();
    table.string('role', 10).notNullable();
    table.string('channel', 8).notNullable();
    table.text('body').nullable();
    table.uuid('reply_to').nullable();
    table.unique(['user_id', 'conversation_id', 'id']);
    table.foreign(['user_id', 'conversation_id', 'reply_to'])
      .references(['user_id', 'conversation_id', 'id']).inTable('jarvis_messages').onDelete('CASCADE');
    table.unique(['user_id', 'id', 'role']);
    table.uuid('request_id').nullable();
    table.string('status', 12).notNullable().defaultTo('completed');
    table.string('provider_key', 40).nullable();
    table.string('model_id', 160).nullable();
    table.foreign(['provider_key', 'model_id']).references(['provider_key', 'model_id']).inTable('jarvis_models');
    table.string('error_code', 40).nullable();
    table.timestamp('lease_until', { useTz: true }).nullable();
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.boolean('context_suppressed').notNullable().defaultTo(false);
    table.string('extraction_state', 12).notNullable().defaultTo('none');
    table.uuid('extraction_request_id').nullable().unique();
    table.timestamp('extraction_after', { useTz: true }).nullable();
    table.smallint('extraction_attempts').notNullable().defaultTo(0);
    table.unique(['conversation_id', 'sequence']);
    table.unique(['user_id', 'request_id']);
    table.index(['user_id', 'status', 'lease_until']);
    table.index(['extraction_state', 'extraction_after']);
    table.index(['reply_to']);
    table.check("status in ('completed','generating','failed','cancelled','interrupted')");
    table.check("channel in ('text','voice')");
    table.check("extraction_state in ('none','pending','processing','done','skipped')");
    table.check("sequence > 0 and ((role = 'user' and reply_to is null and request_id is null and status = 'completed' and body is not null) or (role = 'assistant' and reply_to is not null and request_id is not null and extraction_state = 'none' and (body is not null) = (status = 'completed')))");
  });
  await knex.raw("create unique index jarvis_one_generation_per_conversation on jarvis_messages (conversation_id) where status = 'generating'");

  await knex.schema.createTable('jarvis_memories', table => {
    privateRow(table, knex);
    table.uuid('lineage_id').notNullable();
    table.string('kind', 12).notNullable();
    table.string('canonical_key', 64).notNullable();
    table.string('fingerprint', 64).notNullable();
    table.text('body').nullable();
    table.string('status', 12).notNullable();
    table.string('origin', 12).notNullable();
    table.string('proposed_action', 8).nullable();
    table.integer('revision').notNullable().defaultTo(1);
    table.timestamp('confirmed_at', { useTz: true }).nullable();
    table.timestamp('expires_at', { useTz: true }).nullable();
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.unique(['user_id', 'lineage_id', 'revision']);
    table.index(['user_id', 'kind', 'canonical_key']);
    table.index(['user_id', 'status', 'updated_at']);
    table.index(['user_id', 'fingerprint']);
    table.check("kind in ('fact','preference','interest','goal','skill','work','project','decision')");
    table.check("status in ('candidate','active','archived','superseded')");
    table.check("origin in ('automatic','manual','deleted') and (body is null) = (origin = 'deleted') and (origin <> 'deleted' or status = 'superseded')");
    table.check("revision > 0 and (status <> 'active' or confirmed_at is not null)");
  });
  await knex.raw("create unique index jarvis_active_memory_key on jarvis_memories (user_id, kind, canonical_key) where status = 'active'");
  await knex.raw("create index jarvis_memory_fts on jarvis_memories using gin (to_tsvector('simple', coalesce(body, ''))) where status = 'active'");
  await knex.schema.createTable('jarvis_memory_provenance', table => {
    privateRow(table, knex);
    table.uuid('memory_id').notNullable();
    table.uuid('message_id').notNullable();
    table.string('source_role', 10).notNullable().defaultTo('user');
    table.check("source_role = 'user'");
    table.foreign(['user_id', 'memory_id']).references(['user_id', 'id']).inTable('jarvis_memories').onDelete('CASCADE');
    table.foreign(['user_id', 'message_id', 'source_role']).references(['user_id', 'id', 'role']).inTable('jarvis_messages').onDelete('CASCADE');
    table.unique(['memory_id', 'message_id']);
    table.index(['message_id']);
  });
};

exports.down = async function down(knex) {
  for (const table of ['memory_provenance', 'memories', 'messages', 'conversations', 'projects']) {
    await knex.schema.dropTable('jarvis_' + table);
  }
};
