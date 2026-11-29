const prior = "'assistant_chat','memory_extraction','article_classification','radar_scoring','daily_briefing','complex_reasoning','topic_resolution','topic_expansion','topic_source_relevance'";

function id(table, knex) { table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()')); }
function owner(table) { table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE'); }
function connection(table) {
  table.uuid('connection_id').notNullable();
  table.foreign(['user_id', 'connection_id']).references(['user_id', 'id']).inTable('jarvis_plugin_connections').onDelete('CASCADE');
}
function stamps(table, knex) {
  table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
}
async function purpose(knex, values) {
  await knex.raw('alter table jarvis_token_usage drop constraint jarvis_token_usage_purpose');
  await knex.raw('alter table jarvis_token_usage add constraint jarvis_token_usage_purpose check (purpose in (' + values + '))');
}

exports.up = async function up(knex) {
  await knex.schema.alterTable('jarvis_messages', table => table.boolean('local_only').notNullable().defaultTo(false));
  await purpose(knex, prior + ",'plugin_routing'");
  await knex.schema.createTable('jarvis_plugins', table => {
    id(table, knex);
    table.string('slug', 40).notNullable().unique();
    table.string('name', 80).notNullable();
    table.string('description', 320).notNullable();
    table.string('version', 20).notNullable();
    table.jsonb('capabilities').notNullable().defaultTo('[]');
    table.string('status', 12).notNullable().defaultTo('approved');
    table.check("status in ('approved','disabled')");
    stamps(table, knex);
  });
  await knex('jarvis_plugins').insert({
    slug: 'lapse', name: 'Lapse', description: 'Bring expiration dates and renewal status into Assistant.', version: '1.0.0',
    capabilities: JSON.stringify(['items:read', 'items:create', 'items:update', 'items:renew', 'briefing:read']),
  });
  await knex.schema.createTable('jarvis_plugin_connections', table => {
    id(table, knex);
    owner(table);
    table.uuid('plugin_id').notNullable().references('id').inTable('jarvis_plugins').onDelete('RESTRICT');
    table.string('external_identity', 160).notNullable();
    table.text('credential_ciphertext').nullable();
    table.string('vault_reference', 200).nullable();
    table.string('mode', 8).notNullable();
    table.string('state', 12).notNullable().defaultTo('active');
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('verified_at', { useTz: true }).notNullable();
    table.timestamp('revoked_at', { useTz: true }).nullable();
    table.unique(['user_id', 'id']);
    table.index(['user_id', 'plugin_id', 'created_at']);
    table.check("mode in ('mock','live') and state in ('active','revoked') and (state = 'revoked') = (revoked_at is not null)");
    table.check("num_nonnulls(credential_ciphertext,vault_reference) <= 1 and (state = 'active' or num_nonnulls(credential_ciphertext,vault_reference) = 0)");
    stamps(table, knex);
  });
  await knex.raw("create unique index jarvis_plugin_connection_active on jarvis_plugin_connections (user_id, plugin_id) where state = 'active'");
  await knex.raw("create unique index jarvis_plugin_subject_active on jarvis_plugin_connections (plugin_id, external_identity) where state = 'active'");
  await knex.schema.createTable('jarvis_plugin_permissions', table => {
    owner(table);
    connection(table);
    table.string('scope', 32).notNullable();
    table.string('policy', 20).notNullable();
    table.timestamp('granted_at', { useTz: true }).notNullable();
    table.timestamp('revoked_at', { useTz: true }).nullable();
    table.primary(['connection_id', 'scope']);
  });
  await knex.schema.createTable('jarvis_plugin_executions', table => {
    id(table, knex);
    owner(table);
    connection(table);
    table.uuid('request_id').notNullable();
    table.uuid('conversation_id').nullable();
    table.uuid('reply_id').nullable();
    table.foreign(['user_id', 'conversation_id', 'reply_id'])
      .references(['user_id', 'conversation_id', 'id']).inTable('jarvis_messages').onDelete('CASCADE');
    table.string('tool', 48).notNullable();
    table.string('scope', 32).notNullable();
    table.string('origin', 12).notNullable();
    table.string('state', 12).notNullable();
    table.boolean('mutation').notNullable();
    table.text('sealed_arguments').nullable();
    table.text('sealed_result').nullable();
    table.string('fingerprint', 64).notNullable();
    table.uuid('lease_token').nullable();
    table.timestamp('lease_until', { useTz: true }).nullable();
    table.timestamp('confirm_until', { useTz: true }).nullable();
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.string('code', 32).nullable();
    table.unique(['user_id', 'request_id']);
    table.index(['user_id', 'created_at']);
    table.index(['user_id', 'conversation_id']);
    table.index(['expires_at']);
    table.check("origin in ('assistant','manual','briefing') and state in ('pending','running','succeeded','cancelled','denied','failed','expired','ambiguous')");
    table.check("(origin = 'assistant') = (num_nonnulls(conversation_id,reply_id) = 2) and num_nonnulls(conversation_id,reply_id) <> 1");
    table.check("(lease_token is null) = (lease_until is null) and (state <> 'pending' or (mutation and confirm_until is not null))");
    stamps(table, knex);
  });
  await knex.schema.createTable('jarvis_plugin_audit', table => {
    id(table, knex);
    owner(table);
    connection(table);
    table.uuid('request_id').nullable();
    table.string('tool', 48).notNullable();
    table.string('scope', 32).nullable();
    table.string('outcome', 16).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(['user_id', 'created_at']);
    table.index(['created_at']);
  });
  // This table holds synthetic fixtures only and is removed on disconnect.
  await knex.schema.createTable('jarvis_plugin_mock_items', table => {
    id(table, knex);
    owner(table);
    connection(table);
    table.jsonb('item').notNullable();
    stamps(table, knex);
    table.index(['user_id', 'connection_id']);
  });
};

exports.down = async function down(knex) {
  for (const table of ['jarvis_plugin_mock_items','jarvis_plugin_audit','jarvis_plugin_executions','jarvis_plugin_permissions','jarvis_plugin_connections','jarvis_plugins']) {
    await knex.schema.dropTable(table);
  }
  await knex('jarvis_token_usage').where({ purpose: 'plugin_routing' }).update({ purpose: 'article_classification' });
  await purpose(knex, prior);
  await knex('jarvis_messages').where({ local_only: true, role: 'user' }).update({ context_suppressed: true });
  await knex.schema.alterTable('jarvis_messages', table => table.dropColumn('local_only'));
};
