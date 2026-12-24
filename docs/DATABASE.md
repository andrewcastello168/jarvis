# JARVIS database

The V1 personalization migration adds profile industry, catalog metadata, and a recommendation cache. Canonical subscriptions reuse the existing topic reference and active uniqueness constraint in the watchlist table. See [V1 Personalization](PERSONALIZATION.md) for migration boundaries.

PostgreSQL stores account data and durable product state. Phase 1B targets the local Docker Compose service at `127.0.0.1:55432/jarvis_dev`. Planned tables below describe the target design. The Phase 1B migration creates the account tables. Phases 2 through 4A add AI accounting, Assistant data, and public discovery through the same JARVIS Knex metadata.

## Implemented schema

```mermaid
erDiagram
  JARVIS_USERS ||--|| JARVIS_PROFILES : owns
  JARVIS_USERS ||--|| JARVIS_PREFERENCES : owns
  JARVIS_USERS ||--o{ JARVIS_SESSIONS : authenticates
  JARVIS_USERS ||--o{ JARVIS_INTERESTS : follows
  JARVIS_USERS ||--o{ JARVIS_GOALS : sets
```

All six tables have non-null `created_at` and `updated_at` as `timestamptz`, defaulting to `now()`. Application updates set `updated_at`. PostgreSQL stores instants independently of session timezone. The profile carries the user’s explicit IANA timezone. Goal dates are calendar days, stored as `date`. Every `user_id` below is a non-null UUID FK to `jarvis_users.id` with cascading deletion. Primary and unique keys create their own indexes.

| Table | Remaining columns | Constraints and indexes |
| --- | --- | --- |
| `jarvis_users` | `id uuid`, `email varchar(254)`, `password_hash text`, `status varchar(12)` | PK `id`. Unique normalized email with lowercase/trim check. Status is active or disabled. Password hash is required. |
| `jarvis_sessions` | `id uuid`, `user_id`, `family_id uuid`, `refresh_token_hash varchar(64)`, `device_label varchar(80)?`, `expires_at timestamptz`, `rotated_at timestamptz?`, `revoked_at timestamptz?` | PK `id`. Unique SHA-256 token digest. Index `(user_id, family_id)` and expiration index. Partial unique index allows only one unrotated, unrevoked generation per user and family. |
| `jarvis_profiles` | `user_id`, `display_name varchar(64)`, `occupation varchar(120)?`, `occupation_status varchar(20)?`, `timezone_auto boolean`, `description varchar(1000)?`, `language varchar(32)`, `timezone varchar(80)`, `onboarded_at timestamptz?` | PK/FK `user_id`. Display name must be nonblank. API validates supported language and IANA timezone. A completion timestamp is the authoritative onboarding state. |
| `jarvis_interests` | `id uuid`, `user_id`, `topic varchar(80)`, `normalized_topic varchar(240)`, `priority smallint`, `origin varchar(12)`, `active boolean` | PK `id`. Unique `(user_id, normalized_topic)` after NFKC, whitespace normalization, and lowercasing in the API. Priority 1–5. Origin onboarding, manual, or AI. Creation APIs assign the first two origins. |
| `jarvis_goals` | `id uuid`, `user_id`, `title varchar(120)`, `description varchar(1000)?`, `priority smallint`, `status varchar(12)`, `target_date date?` | PK `id`. Nonblank title, priority 1–5, active/paused/completed status. Index `(user_id, status)`. A user can reuse goal titles. |
| `jarvis_preferences` | `user_id`, `theme varchar(12)`, `notifications jsonb`, `discovery jsonb`, `privacy jsonb`, `voice jsonb` | PK/FK `user_id`. Theme dark/light/system. Each preferences value is an object. API accepts documented keys and merges changes under a row lock. |

`?` denotes a nullable column. Email and account status live in users. Personal details live in profiles. Interests and goals retain their own rows. The preferences table owns settings such as theme and Voice transcript display. The client keeps account data in memory. Preview content on the device is scoped to the signed-in user and has no authoritative profile fields.

## Phase 2 AI tables

| Table | Columns and constraints | Access |
| --- | --- | --- |
| `jarvis_providers` | Provider key PK, display name, secret reference, enabled state, and update time. | Server configuration mirrors. The InferHub reference names an environment variable. |
| `jarvis_models` | Provider FK and external model ID form the PK. Name, enabled state, capabilities, input and output limits, timeout, input/output/cached price caps, update time. | Server allowlist. Existing IDs are retained for historical spend. |
| `jarvis_budgets` | Scope key and period form the PK. Nullable user FK, cap in USD micros, and update time. Scope is an account UUID or the app. Period is daily or monthly. | Operator-controlled application caps and optional personal overrides. Users can read only their effective personal limits. |
| `jarvis_token_usage` | UUID PK, request UUID, nullable user FK, provider FK, composite provider/model FK, purpose, simulation flag, input/output/cached counts, reserved and charged micros, cost kind, status, error code, lease expiry, creation and completion timestamps. Unique user/request ID with indexes for user and date, simulation and date, active leases, and provider/model. | Private per-user accounting. Account removal clears the FK while retaining the app’s financial record. Content is excluded. |

The AI migration is `202611280002_phase_2_ai_engine.cjs`. Phase 3 references its model table and must be rolled back first. Every JARVIS migration uses `jarvis_knex_migrations` and its lock table. [AI accounting and reservation rules](AI_ENGINE.md) describe the UTC windows and unreported usage holds.

## Ownership, retention, and access

- The NestJS service derives the user ID from the verified access token and active session family. Personal queries scope reads, updates, and deletes to that ID. IDs in a request path name resources within the caller’s ownership boundary. There are no direct mobile database connections.
- Each login creates a new family. Rotation holds an owning-user row lock, marks the old generation, and inserts its successor in a single transaction. Verified reuse revokes the family and commits before returning 401. Logout and logout-all use the same lock order. Rotated token hashes remain through family expiration for reuse detection. Production cleanup should remove expired sessions after a short operational window. Phase 1B has no background cleanup job.
- Phase 1B delete APIs hard-delete the caller’s interests and goals. An authorized account deletion procedure can remove the user and cascade these tables. End-user account deletion and automated backup expiry are operational work for a later release. Encrypted backups will expire on a defined schedule, with deletion replay on authorized restoration.
- For the shared Supabase project, provision a dedicated `jarvis` schema and keep the `jarvis_` prefix. Create independent migration and API credentials. Grant the migration identity DDL on the JARVIS schema, and the API identity only required sequence usage and table DML. Remove unintended inherited/public privileges and restrict schema search path. Keep the schema out of the Supabase Data API’s exposed schemas. Lapse retains its own roles, schema, migrations, and deployment.
- Before production, test effective privileges and TLS verification with staging credentials. Use server-side request ownership now and consider RLS on private tables as defense in depth once a transaction-scoped tenant strategy is designed. Shared article readers and polling workers should have distinct roles.

## Migration and backup strategy

`202611280001_phase_1b_accounts.cjs` runs transactionally. `jarvis_knex_migrations` and `jarvis_knex_migrations_lock` record and serialize JARVIS migrations. Shared production deployment should use a direct, verified TLS PostgreSQL connection for migrations and explicitly target the JARVIS schema. Review privileges, lock waits, forward compatibility, and backup restore before applying. Recorded migrations are immutable. Make subsequent changes additive and use forward fixes in production. A local rollback removes the tables and data created by the selected migration batch.

Take encrypted, schema-scoped logical backups with JARVIS-specific credentials. Record migration version and backup time. Restore into an isolated database, verify counts, foreign keys, login mechanics, and ownership permissions, then transfer only the JARVIS schema after reviewing deltas. Avoid restoring a shared infrastructure snapshot over the live Lapse database. Rotate the JWT signing key and revoke restored session rows after recovery. Keep backup access restricted and retention bounded by the agreed data policy. For local development, the Compose named volume persists between runs. Rebuild disposable test data using migrations.

## Phase 3 Assistant tables

Migration `202611280003_phase_3_assistant.cjs` adds five private tables. Each has a UUID primary key, an owner FK, and UTC creation time. Composite FKs enforce same-owner links. Evidence additionally requires a user-role message.

```mermaid
erDiagram
  JARVIS_USERS ||--o{ JARVIS_CONVERSATIONS : owns
  JARVIS_CONVERSATIONS ||--o{ JARVIS_MESSAGES : contains
  JARVIS_MESSAGES ||--o{ JARVIS_MEMORY_PROVENANCE : supports
  JARVIS_MEMORIES ||--o{ JARVIS_MEMORY_PROVENANCE : records
  JARVIS_USERS ||--o{ JARVIS_MEMORIES : owns
  JARVIS_USERS ||--o{ JARVIS_PROJECTS : owns
```

| Table | Main fields and constraints |
| --- | --- |
| `jarvis_conversations` | Title, text or voice channel, archive time, last activity, and update time. Indexed by owner and last activity. |
| `jarvis_messages` | Conversation FK, sequence, role, text body, parent user message, request UUID, generation status, provider/model FK, error code, lease and completion times. Sequence is unique in a conversation. The request ID is unique per user. A partial index allows one generation per conversation. Durable extraction fields store state, request ID, attempts, and lease or retry time. A suppression flag excludes associated historical turns from retrieval. |
| `jarvis_memories` | Lineage UUID, kind, canonical and exact-content hashes, text, status, origin, proposed action, revision, confirmation, expiry, and update time. An active canonical key is unique within an owner and kind. Revision is unique within an owned lineage. An active-text PostgreSQL GIN index supports lexical retrieval. |
| `jarvis_memory_provenance` | Unique memory and user-message pair. Both references cascade on removal, leaving independently confirmed notes intact. |
| `jarvis_projects` | Title, summary, active/paused/completed/archived status, optional target date, and update time. Indexed by owner and status. |

Retention is based on last conversation activity, with a 30, 90, or 365 day setting and a default of 90. Expired conversations are hidden from the app and retrieval. An authenticated, explicit deletion permanently removes expired transcripts. There is no automatic destructive maintenance. The account is capped at 500 conversations, roughly 2,000 message rows per conversation, 5,000 memory and suppression rows, and 200 projects. Memory deletion removes content and evidence, including history, and preserves owner-scoped hashes to suppress revival. See [Memory Engine](MEMORY_ENGINE.md) and [Context Engine](CONTEXT_ENGINE.md).

## Phase 4A shared discovery

Migration `202611280004_phase_4a_discovery.cjs` adds three shared tables with UUID primary keys. None stores a user ID.

| Table | Fields and constraints |
| --- | --- |
| `jarvis_sources` | Name, description, unique normalized endpoint, hostname, public website, connector, feed ID, topics, language, full-content permission, polling interval and schedule, last attempt and last success, consecutive failures, host Retry-After deadline, validators, lease owner/token/deadline, status, origin, and UTC creation/update time. A partial active due index and a hostname/start index support claiming. |
| `jarvis_articles` | Primary source FK, additional attribution UUIDs, source-scoped external ID, unique canonical URL, title, plain text excerpt and permitted body, author, image metadata, fingerprint, identity digests, topics, language, publication and collection times, and UTC creation/update time. Unique primary source and external ID or strong fingerprint keys support deduplication. GIN indexes support identity aliases and topic filtering. |
| `jarvis_polling_logs` | Source FK, unique attempt UUID, outcome, HTTP status, fetched/new/duplicate/skipped counts, duration, sanitized error code and message, and UTC start/completion times. Indexed by source and attempt time and by completion for retention. |

Short claim and completion transactions surround network collection. The application checks the fencing token and lease before committing. Completed logs use a bounded retention window. Article attribution preserves the first source and records subsequent matches. See [Discovery Engine](DISCOVERY_ENGINE.md).

## Phase 4B private Radar

Migration `202611290005_phase_4b_radar.cjs` uses the existing Knex metadata. The public collection remains shared.

| Table | Keys and fields |
| --- | --- |
| `jarvis_feed` | UUID PK, unique user and article FK pair, 0–100 score, grounded reason, direct/related/exploration type, method, policy, optional composite model FK, context and article fingerprints, ranked, seen, expiry, and write times. Indexed for user ranking and expiry. |
| `jarvis_feedback` | Composite user and article PK/FKs, optional positive or negative vote, bookmark and dismissal times, and write times. Saved items use a partial user/bookmark-time index independent of the recommendation. |
| `jarvis_watchlists` | UUID PK, user FK, either a normalized topic or a public source FK, priority, enabled status, and write times. Unique separately by owner/topic and owner/source. |
| `jarvis_radar_state` | User PK/FK, dirty and completed input revisions, article update watermark, fenced lease, next run, refresh cooldown time, daily counter, outcome, and bounded evaluation checkpoints. One row per account avoids per-article rejection rows. |

The migration adds GIN lookups for normalized article text and source attribution. Owner revisions are rotated by relevant profile, interest, project, memory, watchlist, preference, and feedback changes. Privacy changes clear affected recommendations. [Radar Engine](RADAR_ENGINE.md)

## Phase 4C topics and source discovery

Migration `202611290006_phase_4c_topics.cjs` extends the Phase 4B tables in place.

| Table | Keys and fields |
| --- | --- |
| `jarvis_topics` | UUID PK, unique normalized name, public name and description, language, related keywords, facets, resolution state, expansion state, version and UTC timestamps. |
| `jarvis_topic_aliases` | Globally unique normalized alias PK, public display label, topic FK with cascade, origin and UTC timestamps. Canonical labels are included in the alias index so two topic identities cannot claim the same label. |
| `jarvis_watchlists` (extended) | Nullable topic FK with set-null deletion. Partial unique enabled owner/topic index. Optional discovery intent key is separate from the original label. Source subscriptions cannot carry a canonical topic or intent. |
| `jarvis_topic_sources` | Topic/source composite PK and FKs, status, evidence terms, facet coverage, score, mapping origin, validation time and UTC timestamps. Indexed by source and status. |
| `jarvis_topic_jobs` | Stable normalized resolution or topic coverage PK, optional public label and topic FK, nullable initiating account FK, revision, next eligible time, lease token and expiry, state, failure count, coverage, bounded checkpoints/history/review/choices and outbound host reservation. Indexed by due state, outbound hostname and initiating account. |
| `jarvis_web_search_usage` | Request UUID PK, optional actor/topic FKs with set-null deletion, provider, reservation state and UTC request/finish times. Indexed for provider and account quotas. |

```mermaid
erDiagram
  JARVIS_USERS ||--o{ JARVIS_WATCHLISTS : owns
  JARVIS_TOPICS o|--o{ JARVIS_WATCHLISTS : classifies
  JARVIS_TOPICS ||--|{ JARVIS_TOPIC_ALIASES : names
  JARVIS_TOPICS ||--o{ JARVIS_TOPIC_SOURCES : maps
  JARVIS_SOURCES ||--o{ JARVIS_TOPIC_SOURCES : supplies
  JARVIS_SOURCES ||--o{ JARVIS_ARTICLES : first_collects
  JARVIS_TOPICS o|--o{ JARVIS_TOPIC_JOBS : schedules
  JARVIS_USERS o|--o{ JARVIS_TOPIC_JOBS : initiates
  JARVIS_TOPIC_JOBS ||--o{ JARVIS_WEB_SEARCH_USAGE : checkpoints
  JARVIS_USERS ||--o{ JARVIS_FEED : receives
  JARVIS_ARTICLES ||--o{ JARVIS_FEED : recommends
```

The last job-to-usage association is through a durable request UUID in the checkpoint, with no job FK on usage. Catalog rows and articles are shared. Watchlist association, recommendations and account attribution are private. The worker prunes old search reservations after 30 days and preserves bounded public revision checkpoints. Existing watchlist labels and IDs are preserved. The migration does not backfill or contact external services. Rollback removes topic-only state, preserves collected sources and articles, and reclassifies automatic source origins and topic AI usage to previously accepted values without dropping historical charges. [Topic Engine](TOPIC_ENGINE.md) · [Source Discovery](SOURCE_DISCOVERY.md)

## Phase 5 proactive intelligence

Migration `202611290007_phase_5_proactive.cjs` extends notification preferences as validated JSON keys. Existing preferences remain intact. Profile and preference updates dirty the account schedule. Session revocation invalidates matching push subscriptions and cancels outstanding work.

| Table | Keys and fields |
| --- | --- |
| `jarvis_briefings` | UUID PK, owner FK, unique owner/date/kind, timezone, generation status, versioned structured content with article and private evidence references, generation method, policy/model metadata, input fingerprint, unique durable AI request ID, attempt and expiry timestamps. |
| `jarvis_devices` | UUID PK, owner FK, authenticated family, installation UUID, platform, device revision, AES-GCM ciphertext, globally unique token digest, permission and revocation state and timestamps. Active installation uniqueness prevents two owners of one device. |
| `jarvis_notifications` | UUID PK, owner FK, unique owner/event key, kind, local day, title/body, same-owner briefing FK or public article and insight references, up to two related article IDs, priority, read state and timestamps. Indexed for unread and retention. |
| `jarvis_notification_history` | UUID PK, owner FK, same-owner event and device FKs, device revision and unique event/device/attempt tuple. Provider, ticket, receipt, sanitized error, retry state, due time, lease and timestamps. |
| `jarvis_proactive_state` | Owner PK and FK, next briefing and alert times, last local-day checkpoint, revision, lease token/expiry, refresh and alert cooldowns and active request UUID. |

```mermaid
erDiagram
  JARVIS_USERS ||--o{ JARVIS_BRIEFINGS : owns
  JARVIS_USERS ||--|| JARVIS_PROACTIVE_STATE : schedules
  JARVIS_USERS ||--o{ JARVIS_DEVICES : registers
  JARVIS_USERS ||--o{ JARVIS_NOTIFICATIONS : receives
  JARVIS_BRIEFINGS o|--o{ JARVIS_NOTIFICATIONS : references
  JARVIS_ARTICLES o|--o{ JARVIS_NOTIFICATIONS : references
  JARVIS_NOTIFICATIONS ||--o{ JARVIS_NOTIFICATION_HISTORY : attempts
  JARVIS_DEVICES ||--o{ JARVIS_NOTIFICATION_HISTORY : destination
```

Push tokens are never exported through the API. Records are scoped to the owner. Retention limits are 30 days for briefings and delivery history, seven days for alert and insight events, and 90 days for revoked installation metadata. Rollback removes only Phase 5 tables and triggers. Existing recommendations, preferences and AI ledger entries are preserved. [Proactive Engine](PROACTIVE_ENGINE.md) · [Notification Engine](NOTIFICATION_ENGINE.md)

## Phase 6A plugins

Additive migration `202611290008_phase_6a_plugins.cjs` seeds the approved Lapse catalog, adds `plugin_routing` to the existing AI ledger and marks explicitly local Assistant turns. It uses the existing migration metadata.

| Table | Keys, fields and ownership |
| --- | --- |
| `jarvis_plugins` | UUID PK, unique registered slug, name, description, contract version, capabilities and status. |
| `jarvis_plugin_connections` | UUID PK, same-owner relationship keys, plugin FK, verified external identity, at most one sealed credential or vault reference, mode, verification/expiry/revocation and timestamps. Active owner/plugin and external identity/plugin pairs are unique. |
| `jarvis_plugin_permissions` | Composite connection/scope PK and same-owner FK, policy version, grant time and revocation time. |
| `jarvis_plugin_executions` | Owner and connection FK, optional same-owner conversation reply FK, unique owner/request ID, tool, origin, scope, fingerprint, confirmation expiry, lease, status, result expiry and sealed argument/result envelopes. Indexes support owned history and retention. |
| `jarvis_plugin_audit` | Same-owner connection FK, request ID, tool, scope, outcome and timestamp. No tool payloads. |
| `jarvis_plugin_mock_items` | Same-owner connection FK and small synthetic item JSON. Cleared on disconnect. Live item data remains owned by Lapse. |

```mermaid
erDiagram
  JARVIS_PLUGINS ||--o{ JARVIS_PLUGIN_CONNECTIONS : registers
  JARVIS_USERS ||--o{ JARVIS_PLUGIN_CONNECTIONS : owns
  JARVIS_PLUGIN_CONNECTIONS ||--o{ JARVIS_PLUGIN_PERMISSIONS : grants
  JARVIS_PLUGIN_CONNECTIONS ||--o{ JARVIS_PLUGIN_EXECUTIONS : authorizes
  JARVIS_MESSAGES o|--o{ JARVIS_PLUGIN_EXECUTIONS : records
  JARVIS_PLUGIN_CONNECTIONS ||--o{ JARVIS_PLUGIN_AUDIT : tracks
  JARVIS_PLUGIN_CONNECTIONS ||--o{ JARVIS_PLUGIN_MOCK_ITEMS : seeds
```

Rollback removes the plugin tables and local-only marker. It first applies the existing context-suppression flag to plugin prompts so older code still excludes them. Retired ledger purposes map to the existing classification purpose to preserve accounting. [Plugin Engine](PLUGIN_ENGINE.md)

## Phase 7 device voice

Voice Mode uses existing conversation channels, `jarvis_preferences.voice`, and the Assistant text ledger. The published `202611290009_phase_7_voice.cjs` migration remains intact. The forward `202611290010_retire_speech_usage.cjs` migration removes the empty legacy table or preserves populated accounting under `jarvis_legacy_speech_usage`. The active application no longer queries it. Existing preferences and conversation text remain authoritative. [Voice Mode](VOICE_ENGINE.md)

## Planned relationships

```mermaid
erDiagram
  JARVIS_USERS ||--o{ JARVIS_INSIGHTS : receives
  JARVIS_BACKGROUND_JOBS ||--o{ JARVIS_JOB_RUNS : executes
```

Planned entity PKs are UUID `id` unless specified. Private rows carry an indexed user FK and use a same-owner composite FK when linking private records. Tables have UTC creation/update timestamps unless append-only. Payload columns store bounded, versioned data. Exact types and retention durations become release requirements before their migrations.

| Planned table | Columns and key/index plan | Ownership and retention |
| --- | --- | --- |
| `jarvis_insights` | user FK, kind, body, provenance label, priority, status, expiry. Index user/status/expiry. | Private; expire old insights and honor source deletion. |
| `jarvis_background_jobs` | nullable user FK, kind, idempotency key, scheduled/run times, state, attempt, lease fencing token, bounded arguments. Unique idempotency key, runnable partial index. | Service-only. Remove arguments after completion and keep short metadata history. |
| `jarvis_job_runs` | job FK, attempt number, start/end, sanitized outcome. Unique job/attempt. | Append-only operational history with bounded retention. |
| `jarvis_plugin_permissions` | connection FK, scope, grant/revoke times, policy version. Unique connection/scope. | Private, explicit scoped grants and checked at action time. |

## Planned Radar and integrations

Phase 4A already collects shared public RSS and Atom articles. Later discovery phases add user-specific ranking and automated registration.

Candidate selection first applies inexpensive topic, keyword, time, language, watchlist, and duplicate filters. A bounded batch of candidates then goes to a provider-independent scorer with compact, consented personal context. Rank thresholds are configurable heuristics. Include direct interest matches, related matches, and a capped exploration share. Store only qualifying recommendations. Feedback changes filtering and ranking weights. Automatic Source Discovery uses a separately configured search provider to find public feeds, then validates, deduplicates, and registers eligible RSS or Atom sources for ordinary scheduled polling.

All future fetchers use a restricted outbound client. Require allowed schemes and ports, validate resolved addresses and every redirect, and prevent connections to local, private, link-local, metadata, and other nonpublic targets. Use connection, redirect, decompressed-size, XML depth, and execution limits. Disable XML external entities and DTD resolution. Treat titles, HTML, and feed payloads as hostile content, sanitize rendering, and keep content separate from AI instructions. Execute allowlisted connector types with validated settings.

Lapse remains an independent service. Phase 6A uses a mock while the proposed delegated integration contract awaits Lapse changes. JARVIS needs no grants on Lapse tables.

## Production V1

The V1 forward migration adds global briefing policy, bounded generation retry and AI ranking counters, and reference-safe article cleanup. Prepare the isolated schema and database roles before running migrations. [Production operation](PRODUCTION_V1.md)


Migration 13 adds canonical catalog data and channel onboarding support. Migration 14 adds nullable `jarvis_profiles.occupation_status` and `timezone_auto` (default true to retain device sync). The public `jarvis_backgrounds` dictionary has a name primary key and a text array of aliases. The API reads this dictionary and keeps manual entries on their owner's profile. No PostgreSQL search extension is required.

The per-account wall time lives in `jarvis_preferences.notifications.briefingTime`. Older rows inherit the global policy. Existing unique indexes protect channel subscriptions, shared work keys, and briefing history. The new experience reuses the same queues, data ownership and retention policies.

## Management migration 15

`202612210015_management.cjs` keeps the existing user, provider, model, topic and ledger tables. It adds user roles, account AI policy and quotas, encrypted personal and provider credentials, a managed catalog flag, a topic discovery pause flag, and per-request access mode and token reservations. The singleton `jarvis_system` stores the owner reference, versioned settings and route overrides. A partial unique index and a trigger enforce a single protected owner. Use the [one-time CLI](ADMIN_CONSOLE.md) with the migration connection only.

`jarvis_admin_audit` records privileged changes and selected account events, with insert and read privileges for the runtime. `jarvis_job_schedules` and `jarvis_job_runs` track the six shared worker operations, their leases, actor IDs, counters and execution times. Existing per-item claims and daily uniqueness remain in force. The cleanup function keeps its reference checks, batch bounds and locks while accepting the configured article retention period. Apply the updated [role grants and Cron schedules](PRODUCTION_V1.md) with the database upgrade.

## Personal intelligence

[Migration 19 and the monitoring lifecycle](PERSONAL_INTELLIGENCE.md#scheduling-and-storage) extend per-account state with recurring checks and bounded run history. The existing encrypted plugin execution and notification tables remain the source of truth for actions and delivery.
