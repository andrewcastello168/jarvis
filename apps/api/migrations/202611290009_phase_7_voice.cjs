exports.up = async function (db) {
  await db.schema.createTable('jarvis_speech_usage', table => {
    table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
    table.uuid('request_id').notNullable();
    table.primary(['user_id', 'request_id']);
    table.string('provider', 12).notNullable();
    table.string('model', 50).notNullable();
    table.boolean('simulated').notNullable();
    table.integer('duration_ms').notNullable();
    table.integer('reserved_micros').notNullable();
    table.integer('estimated_micros').nullable();
    table.string('status', 12).notNullable();
    table.timestamp('started_at', { useTz: true }).notNullable();
    table.timestamp('deadline_at', { useTz: true }).notNullable();
    table.timestamp('finished_at', { useTz: true }).nullable();
    table.index('started_at');
    table.index(['user_id', 'started_at']);
    table.index(['status', 'deadline_at']);
    table.check("provider in ('mock', 'openai') and simulated = (provider = 'mock')");
    table.check("status in ('running', 'completed', 'failed', 'ambiguous')");
    table.check('duration_ms between 500 and 60000 and reserved_micros >= 0 and (estimated_micros is null or estimated_micros >= 0)');
  });
};

exports.down = db => db.schema.dropTable('jarvis_speech_usage');
