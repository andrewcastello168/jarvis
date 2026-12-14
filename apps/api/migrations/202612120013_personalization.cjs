const catalog = [
  ['Technology', 'Technology', 'Technology policy, products and IT industry trends', ['information technology', 'tech industry']],
  ['Artificial Intelligence', 'Technology', 'Machine learning, AI research and applications in software and IT', ['AI', 'Kecerdasan Buatan']],
  ['Software Engineering', 'Technology', 'Software development, architecture, backend engineering and programming practices', ['software development', 'rekayasa perangkat lunak']],
  ['Cybersecurity', 'Technology', 'Information security, vulnerabilities, threats and security operations in IT', ['Cyber Security', 'Cyber-Security', 'Keamanan Siber']],
  ['Cloud Computing', 'Technology', 'Cloud services, distributed infrastructure and platform engineering', ['cloud infrastructure', 'komputasi awan']],
  ['Network Infrastructure', 'Technology', 'Network engineering, routing, switching, telecom and operations', ['computer networking', 'infrastruktur jaringan']],
  ['Data & Analytics', 'Technology', 'Data engineering, analysis, business intelligence and data platforms', ['data analytics', 'analitik data']],
  ['IT Strategy', 'Technology', 'Enterprise IT planning, governance, leadership and investment strategy', ['information technology strategy', 'strategi TI']],
  ['Business Strategy', 'Business', 'Competitive strategy, corporate planning and business models', ['strategi bisnis']],
  ['Entrepreneurship', 'Business', 'Starting and scaling businesses, founders and innovation', ['kewirausahaan']],
  ['Leadership & Management', 'Business', 'Team leadership, management practices and organizational development', ['leadership and management', 'kepemimpinan']],
  ['Marketing', 'Business', 'Brand, campaigns, market research and customer acquisition', ['pemasaran']],
  ['Retail & E-commerce', 'Business', 'Retail operations and online commerce', ['retail and e-commerce', 'retail dan perdagangan elektronik']],
  ['Personal Finance', 'Finance', 'Household budgeting, saving and financial literacy', ['keuangan pribadi']],
  ['Investing', 'Finance', 'Investment markets, asset classes and portfolio education', ['investasi']],
  ['Economics', 'Finance', 'Economics research, economic indicators and monetary policy', ['ekonomi']],
  ['Career Development', 'Career & Education', 'Professional skills, career progression and training', ['pengembangan karier']],
  ['Job Market', 'Career & Education', 'Labor market trends, hiring and employment statistics', ['pasar kerja']],
  ['Education & Learning', 'Career & Education', 'Teaching, education policy and learning practices', ['education and learning', 'pendidikan']],
  ['Science', 'Science & Health', 'Scientific discoveries and research across disciplines', ['sains']],
  ['Health & Wellness', 'Science & Health', 'Public health, fitness and evidence-based wellbeing', ['health and wellness', 'kesehatan dan kebugaran']],
  ['Environment & Sustainability', 'Science & Health', 'Environmental science, climate, conservation and sustainability', ['environment and sustainability', 'lingkungan dan keberlanjutan']],
  ['World News', 'Global Affairs', 'International news and current affairs', ['berita dunia']],
  ['Politics & Public Policy', 'Global Affairs', 'Government, elections and public policy analysis', ['politics and public policy', 'politik dan kebijakan publik']],
  ['Photography', 'Lifestyle', 'Photography techniques, cameras, visual work and industry updates', ['fotografi']],
  ['Music', 'Lifestyle', 'Music releases, culture, performance and industry news', ['musik']],
  ['Film & Entertainment', 'Lifestyle', 'Cinema, television and entertainment news', ['film and entertainment', 'film dan hiburan']],
  ['Sports', 'Lifestyle', 'Sport competitions, teams and athletes', ['olahraga']],
  ['Travel', 'Lifestyle', 'Travel destinations, culture and practical information', ['wisata']],
  ['Automotive', 'Lifestyle', 'Vehicle technology, manufacturers and automotive markets', ['otomotif']],
];
const normalized = value => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

exports.up = async function up(db) {
  await db.schema.alterTable('jarvis_profiles', table => {
    table.string('industry', 120).nullable();
    table.boolean('channel_model').notNullable().defaultTo(false);
    table.timestamp('interest_window', { useTz: true }).nullable();
    table.smallint('interest_requests').notNullable().defaultTo(0);
  });
  // Existing accounts enter the channel flow. Only already-canonical subscriptions are public.
  await db('jarvis_profiles').update({ channel_model: true });
  await db('jarvis_radar_state').update({ revision: db.raw('gen_random_uuid()'), next_run_at: db.fn.now() });
  await db.schema.alterTable('jarvis_topics', table => {
    table.string('category', 40).nullable();
    table.boolean('master').notNullable().defaultTo(false);
  });
  await db.schema.alterTable('jarvis_watchlists', table => {
    table.boolean('onboarding_selection').notNullable().defaultTo(false);
  });
  await db.raw("create index jarvis_topic_alias_prefix on jarvis_topic_aliases (normalized_alias varchar_pattern_ops)");
  await db.raw("create index jarvis_topic_compact_alias on jarvis_topic_aliases (regexp_replace(normalized_alias, '[ -]', '', 'g'))");
  await db.raw("create index jarvis_topic_scope_words on jarvis_topics using gin (to_tsvector('simple', normalized_name || ' ' || description))");
  await db.schema.createTable('jarvis_interest_recommendations', table => {
    table.string('key', 64).primary();
    table.jsonb('recommendations').nullable();
    table.timestamp('expires_at', { useTz: true }).notNullable().index();
    table.uuid('lease').nullable();
  });
  await db.raw('alter table jarvis_token_usage drop constraint jarvis_token_usage_purpose');
  await db.raw(`alter table jarvis_token_usage add constraint jarvis_token_usage_purpose check (purpose in (
    'assistant_chat','memory_extraction','article_classification','radar_scoring','daily_briefing','complex_reasoning',
    'topic_resolution','topic_expansion','topic_source_relevance','plugin_routing','interest_recommendation','interest_validation'))`);

  for (const [name, category, description, aliases] of catalog) {
    const keys = [name, ...aliases].map(normalized);
    const match = await db('jarvis_topic_aliases').whereIn('normalized_alias', keys)
      .orderByRaw('normalized_alias = ? desc', [keys[0]]).orderBy('normalized_alias').first('topic_id');
    const canonical = match ? { id: match.topic_id } : await db('jarvis_topics').whereIn('normalized_name', keys)
      .orderByRaw('normalized_name = ? desc', [keys[0]]).orderBy('normalized_name').first('id');
    const [topic] = canonical ? [canonical] : await db('jarvis_topics').insert({
      name, normalized_name: keys[0], description, keywords: [name, ...aliases], category, master: true,
    }).returning('id');
    await db('jarvis_topics').where({ id: topic.id }).update({ master: true, category });
    await db('jarvis_topics').where({ id: topic.id, description: '' }).update({ description, keywords: [name, ...aliases] });
    await db('jarvis_topic_aliases').insert([name, ...aliases].map((label, index) => ({
      normalized_alias: keys[index], label, topic_id: topic.id, origin: index ? 'verified' : 'canonical',
    }))).onConflict('normalized_alias').ignore();
  }
  // Reuse explicit onboarding selections from the shipped public interest picker.
  // Private manual labels and legacy discovery consent are left as originally stored.
  await db.raw(`
    insert into jarvis_watchlists (user_id, topic, normalized_topic, topic_id, priority)
    select distinct on (i.user_id, t.id) i.user_id, t.name, t.normalized_name, t.id, i.priority
    from jarvis_interests i
    join jarvis_topic_aliases a on a.normalized_alias = i.normalized_topic
    join jarvis_topics t on t.id = a.topic_id and t.master
    where i.active and i.origin = 'onboarding'
      and i.normalized_topic in ('technology','ai','photography','business','finance','science','music','sports','design')
      and not exists (select 1 from jarvis_watchlists w where w.user_id = i.user_id and w.topic_id = t.id)
    order by i.user_id, t.id, i.priority desc, i.id
    on conflict do nothing
  `);

};

exports.down = async function down() {
  throw new Error('Personalization is forward-only. Restore a reviewed schema backup to reverse it.');
};
