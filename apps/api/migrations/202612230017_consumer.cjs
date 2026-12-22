// A provider can be retired without losing foreign keys on historical charges.
exports.up = async (db) => {
  await db.raw(`
    alter table jarvis_providers add column options jsonb not null default '{}',
      add column retired_at timestamptz, add column inference_at timestamptz;
    alter table jarvis_system add column lapse_config jsonb;
    alter table jarvis_token_usage drop constraint jarvis_token_usage_purpose;
    alter table jarvis_token_usage add constraint jarvis_token_usage_purpose check (purpose in (
      'assistant_chat','memory_extraction','article_classification','radar_scoring','daily_briefing','complex_reasoning',
      'topic_resolution','topic_expansion','topic_source_relevance','plugin_routing','interest_recommendation','interest_validation',
      'article_summary','provider_probe'));
    alter table jarvis_sources drop constraint jarvis_sources_connector_check;
    alter table jarvis_sources add constraint jarvis_sources_connector_check check (connector in ('rss','atom','jsonfeed'));
  `);
};

exports.down = async (db) => {
  // Refuse rollback if it would orphan an existing JSON feed. Keep the
  // expanded purpose check so historical charges always retain their label.
  await db.raw(`
    alter table jarvis_sources drop constraint jarvis_sources_connector_check;
    alter table jarvis_sources add constraint jarvis_sources_connector_check check (connector in ('rss','atom'));
    alter table jarvis_system drop column lapse_config;
    alter table jarvis_providers drop column options, drop column retired_at, drop column inference_at;
  `);
};
