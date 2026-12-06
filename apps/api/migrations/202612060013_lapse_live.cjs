exports.up = async knex => {
  await knex.schema.alterTable('jarvis_plugin_connections', table => {
    table.uuid('refresh_fence').nullable();
    table.timestamp('refresh_until', { useTz: true }).nullable();
    table.timestamp('relink_at', { useTz: true }).nullable();
  });
  await knex.schema.createTable('jarvis_lapse_link_attempts', table => {
    table.string('state_digest', 64).primary();
    table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
    table.uuid('family_id').notNullable();
    table.string('surface', 6).notNullable();
    table.text('verifier').nullable();
    table.text('credential').nullable();
    table.string('handoff_digest', 64).unique();
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.index(['user_id', 'created_at']);
    table.index('expires_at');
    table.check("surface in ('web','native')");
  });
};

exports.down = async knex => {
  if (await knex('jarvis_plugin_connections').where({ mode: 'live', state: 'active' }).first('id')) {
    throw new Error('Unlink active live Lapse connections before removing their refresh fencing.');
  }
  await knex.schema.dropTable('jarvis_lapse_link_attempts');
  await knex.schema.alterTable('jarvis_plugin_connections', table => table.dropColumns('refresh_fence', 'refresh_until', 'relink_at'));
};
