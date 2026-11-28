exports.up = async function up(knex) {
  const times = table => {
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  };
  const owner = table => table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');

  await knex.schema.createTable('jarvis_users', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('email', 254).notNullable().unique();
    table.text('password_hash').notNullable();
    table.string('status', 12).notNullable().defaultTo('active');
    table.check("email = lower(btrim(email)) and length(email) > 0");
    table.check("status in ('active', 'disabled')");
    times(table);
  });
  await knex.schema.createTable('jarvis_sessions', table => {
    table.uuid('id').primary();
    owner(table);
    table.uuid('family_id').notNullable();
    table.string('refresh_token_hash', 64).notNullable().unique();
    table.string('device_label', 80).nullable();
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('rotated_at', { useTz: true }).nullable();
    table.timestamp('revoked_at', { useTz: true }).nullable();
    table.index(['user_id', 'family_id']);
    table.index(['expires_at']);
    times(table);
  });
  await knex.raw('create unique index jarvis_sessions_one_current on jarvis_sessions (user_id, family_id) where rotated_at is null and revoked_at is null');
  await knex.schema.createTable('jarvis_profiles', table => {
    owner(table).primary();
    table.string('display_name', 64).notNullable();
    table.string('occupation', 120).nullable();
    table.string('description', 1000).nullable();
    table.string('language', 32).notNullable().defaultTo('English');
    table.string('timezone', 80).notNullable().defaultTo('UTC');
    table.timestamp('onboarded_at', { useTz: true }).nullable();
    table.check('length(btrim(display_name)) > 0');
    times(table);
  });
  await knex.schema.createTable('jarvis_interests', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.string('topic', 80).notNullable();
    table.string('normalized_topic', 240).notNullable();
    table.smallint('priority').notNullable().defaultTo(3);
    table.string('origin', 12).notNullable().defaultTo('manual');
    table.boolean('active').notNullable().defaultTo(true);
    table.unique(['user_id', 'normalized_topic']);
    table.check('length(btrim(normalized_topic)) > 0');
    table.check('priority between 1 and 5');
    table.check("origin in ('onboarding', 'manual', 'ai')");
    times(table);
  });
  await knex.schema.createTable('jarvis_goals', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.string('title', 120).notNullable();
    table.string('description', 1000).nullable();
    table.smallint('priority').notNullable().defaultTo(3);
    table.string('status', 12).notNullable().defaultTo('active');
    table.date('target_date').nullable();
    table.index(['user_id', 'status']);
    table.check('length(btrim(title)) > 0');
    table.check('priority between 1 and 5');
    table.check("status in ('active', 'paused', 'completed')");
    times(table);
  });
  await knex.schema.createTable('jarvis_preferences', table => {
    owner(table).primary();
    table.string('theme', 12).notNullable().defaultTo('dark');
    table.jsonb('notifications').notNullable().defaultTo('{}');
    table.jsonb('discovery').notNullable().defaultTo('{}');
    table.jsonb('privacy').notNullable().defaultTo('{}');
    table.jsonb('voice').notNullable().defaultTo('{}');
    table.check("theme in ('dark', 'light', 'system')");
    for (const field of ['notifications', 'discovery', 'privacy', 'voice']) {
      table.check(`jsonb_typeof(${field}) = 'object'`);
    }
    times(table);
  });
};

exports.down = async function down(knex) {
  for (const name of ['preferences', 'goals', 'interests', 'profiles', 'sessions', 'users']) {
    await knex.schema.dropTable(`jarvis_${name}`);
  }
};
