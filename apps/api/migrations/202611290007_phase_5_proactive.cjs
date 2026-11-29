function owner(table) {
  table.uuid('user_id').notNullable().references('id').inTable('jarvis_users').onDelete('CASCADE');
}

function stamped(table, knex) {
  table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
}

function times(table, names) {
  for (const name of names) table.timestamp(name, { useTz: true }).nullable();
}

exports.up = async function up(knex) {
  await knex.schema.createTable('jarvis_briefings', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.string('kind', 10).notNullable();
    table.date('local_date').notNullable();
    table.string('timezone', 80).notNullable();
    table.string('status', 12).notNullable().defaultTo('queued');
    table.jsonb('content').notNullable().defaultTo('{}');
    table.string('method', 10).nullable();
    table.string('policy', 24).notNullable();
    table.string('provider_key', 32).nullable();
    table.string('model_id', 160).nullable();
    table.string('input_fingerprint', 64).nullable();
    table.uuid('request_id').notNullable().unique().defaultTo(knex.raw('gen_random_uuid()'));
    times(table, ['ai_started_at', 'generated_at']);
    table.timestamp('expires_at', { useTz: true }).notNullable();
    stamped(table, knex);
    table.unique(['id', 'user_id']);
    table.unique(['user_id', 'local_date', 'kind']);
    table.index(['user_id', 'local_date', 'generated_at']);
    table.index(['expires_at']);
    table.check("kind in ('daily','manual') and status in ('queued','generating','ready','failed')");
    table.check("method is null or method in ('local','mock','ai')");
    table.check("jsonb_typeof(content) = 'object'");
  });

  await knex.schema.createTable('jarvis_devices', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.uuid('installation_id').notNullable();
    table.uuid('family_id').notNullable();
    table.uuid('revision').notNullable().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('platform', 10).notNullable();
    table.string('token_ciphertext', 512).nullable();
    table.string('token_digest', 64).nullable();
    table.string('permission', 16).notNullable();
    times(table, ['revoked_at']);
    table.timestamp('last_seen_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    stamped(table, knex);
    table.unique(['id', 'user_id']);
    table.unique('token_digest');
    table.index(['user_id', 'family_id', 'revoked_at']);
    table.check("platform in ('ios','android') and permission in ('granted','denied','undetermined')");
    table.check("(revoked_at is null and permission = 'granted' and token_ciphertext is not null and token_digest is not null) or (revoked_at is not null and token_ciphertext is null and token_digest is null)");
  });
  await knex.raw('create unique index jarvis_devices_active_installation on jarvis_devices (installation_id) where revoked_at is null');

  await knex.schema.createTable('jarvis_notifications', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.string('kind', 14).notNullable();
    table.string('event_key', 160).notNullable();
    table.string('title', 120).notNullable();
    table.string('body', 240).notNullable();
    table.date('local_date').notNullable();
    table.uuid('briefing_id').nullable();
    table.uuid('article_id').nullable().references('id').inTable('jarvis_articles').onDelete('CASCADE');
    table.specificType('related_articles', 'uuid[]').notNullable().defaultTo('{}');
    table.jsonb('evidence').nullable();
    table.smallint('priority').notNullable().defaultTo(1);
    times(table, ['read_at']);
    table.timestamp('expires_at', { useTz: true }).notNullable();
    stamped(table, knex);
    table.unique(['id', 'user_id']);
    table.unique(['user_id', 'event_key']);
    table.foreign(['briefing_id', 'user_id']).references(['id', 'user_id']).inTable('jarvis_briefings').onDelete('CASCADE');
    table.index(['user_id', 'created_at']);
    table.index(['user_id', 'local_date', 'kind']);
    table.index(['expires_at']);
    table.check("kind in ('briefing','radar','insight') and priority between 1 and 3");
    table.check("cardinality(related_articles) <= 2 and (kind = 'radar' or cardinality(related_articles) = 0)");
    table.check("(kind = 'briefing') = (briefing_id is not null) and (kind = 'radar') = (article_id is not null) and (kind = 'insight') = (evidence is not null)");
  });
  await knex.raw('create index jarvis_notifications_unread on jarvis_notifications (user_id, created_at) where read_at is null');

  await knex.schema.createTable('jarvis_notification_history', table => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    owner(table);
    table.uuid('notification_id').notNullable();
    table.uuid('device_id').notNullable();
    table.uuid('device_revision').notNullable();
    table.string('provider', 8).notNullable();
    table.string('state', 12).notNullable().defaultTo('queued');
    table.smallint('attempt').notNullable().defaultTo(1);
    table.string('ticket_id', 160).nullable();
    table.string('receipt_id', 160).nullable();
    table.string('error_code', 36).nullable();
    table.boolean('retryable').notNullable().defaultTo(false);
    table.uuid('lease_token').nullable();
    table.timestamp('next_at', { useTz: true }).notNullable();
    times(table, ['lease_until', 'sent_at', 'receipt_at']);
    stamped(table, knex);
    table.foreign(['notification_id', 'user_id']).references(['id', 'user_id']).inTable('jarvis_notifications').onDelete('CASCADE');
    table.foreign(['device_id', 'user_id']).references(['id', 'user_id']).inTable('jarvis_devices').onDelete('CASCADE');
    table.unique(['notification_id', 'device_id', 'attempt']);
    table.index(['provider', 'state', 'next_at']);
    table.index(['device_id', 'created_at']);
    table.index(['created_at']);
    table.check("provider in ('mock','expo') and state in ('queued','sending','submitted','accepted','failed','ambiguous','cancelled')");
    table.check("attempt between 1 and 3 and (lease_token is null) = (lease_until is null)");
  });

  await knex.schema.createTable('jarvis_proactive_state', table => {
    table.uuid('user_id').primary().references('id').inTable('jarvis_users').onDelete('CASCADE');
    table.uuid('revision').notNullable().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('lease_token').nullable();
    table.uuid('request_id').nullable();
    table.date('last_local_date').nullable();
    times(table, ['lease_until', 'next_briefing_at', 'next_alert_at', 'manual_requested_at', 'last_radar_at', 'last_insight_at']);
    stamped(table, knex);
    table.index('next_briefing_at');
    table.index('next_alert_at');
    table.check('(lease_token is null) = (lease_until is null)');
  });

  await knex.raw(`
    create function jarvis_proactive_dirty() returns trigger language plpgsql as $$
    begin
      if tg_table_name = 'jarvis_preferences' then
        if new.notifications is not distinct from old.notifications and
          new.privacy->'personalization' is not distinct from old.privacy->'personalization' then return new; end if;
        update jarvis_notification_history h set state = 'cancelled', lease_token = null, lease_until = null,
          error_code = 'NO_ACTIVE_PERMISSION', updated_at = clock_timestamp()
          from jarvis_notifications n where n.id = h.notification_id and h.user_id = new.user_id and h.state in ('queued','sending')
          and ((new.notifications->'push') is distinct from 'true'::jsonb or new.privacy->'personalization' = 'false'::jsonb
            or (n.kind = 'briefing' and (new.notifications->'briefing') is distinct from 'true'::jsonb)
            or (n.kind = 'radar' and (new.notifications->'radarAlerts') is distinct from 'true'::jsonb)
            or (n.kind = 'insight' and (new.notifications->'personalInsights') is distinct from 'true'::jsonb));
      elsif new.timezone is not distinct from old.timezone and new.onboarded_at is not distinct from old.onboarded_at then
        return new;
      end if;
      insert into jarvis_proactive_state(user_id, next_briefing_at, next_alert_at)
        values (new.user_id, clock_timestamp(), clock_timestamp())
        on conflict(user_id) do update set revision = gen_random_uuid(),
          next_briefing_at = clock_timestamp(), next_alert_at = clock_timestamp(), updated_at = clock_timestamp();
      return new;
    end $$;
    create trigger jarvis_proactive_preferences after update of notifications, privacy on jarvis_preferences
      for each row execute procedure jarvis_proactive_dirty();
    create trigger jarvis_proactive_profile after update of timezone, onboarded_at on jarvis_profiles
      for each row execute procedure jarvis_proactive_dirty();
    insert into jarvis_proactive_state (user_id, next_briefing_at, next_alert_at)
      select p.user_id, clock_timestamp(), clock_timestamp() from jarvis_preferences p
      where p.notifications->'briefing' = 'true'::jsonb
      on conflict do nothing;
    create function jarvis_revoke_push_family() returns trigger language plpgsql as $$
    begin
      update jarvis_devices set revoked_at = new.revoked_at, token_ciphertext = null, token_digest = null, updated_at = clock_timestamp()
        where user_id = new.user_id and family_id = new.family_id and revoked_at is null;
      return new;
    end $$;
    create trigger jarvis_push_family_revoked after update of revoked_at on jarvis_sessions
      for each row when (old.revoked_at is null and new.revoked_at is not null) execute procedure jarvis_revoke_push_family();
    create function jarvis_cancel_old_device_delivery() returns trigger language plpgsql as $$
    begin
      update jarvis_notification_history set state = 'cancelled', lease_token = null, lease_until = null,
        error_code = 'NO_ACTIVE_PERMISSION', updated_at = clock_timestamp()
        where device_id = old.id and state in ('queued','sending');
      return new;
    end $$;
    create trigger jarvis_push_device_changed after update of revoked_at, revision on jarvis_devices
      for each row when (old.revoked_at is distinct from new.revoked_at or old.revision is distinct from new.revision)
      execute procedure jarvis_cancel_old_device_delivery();
  `);
};

exports.down = async function down(knex) {
  await knex.raw(`
    drop trigger jarvis_push_device_changed on jarvis_devices;
    drop function jarvis_cancel_old_device_delivery();
    drop trigger jarvis_push_family_revoked on jarvis_sessions;
    drop function jarvis_revoke_push_family();
    drop trigger jarvis_proactive_preferences on jarvis_preferences;
    drop trigger jarvis_proactive_profile on jarvis_profiles;
    drop function jarvis_proactive_dirty();
  `);
  for (const table of ['jarvis_notification_history', 'jarvis_notifications', 'jarvis_devices', 'jarvis_briefings', 'jarvis_proactive_state']) {
    await knex.schema.dropTable(table);
  }
};
