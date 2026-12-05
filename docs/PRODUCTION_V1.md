# JARVIS V1 production operation

Vercel runs the existing NestJS entry point. Supabase PostgreSQL stores data and the existing per-engine due times, leases, and checkpoints. Supabase Cron supplies the schedule in UTC. Open model access and push delivery gradually after verifying an isolated deployment.

## Prepare the database

1. Provision a dedicated `jarvis` schema and separate migration, API, and operator privileges. Set the migration/API roles' database-level role default to `search_path = jarvis, pg_catalog` so it is applied on each pooled backend. The API verifies the current schema at startup. Keep the schema out of the Supabase Data API's exposed schemas. Leave existing application schemas and grants in place. For an existing JARVIS deployment, inspect the current schema and migration metadata before changing the search path. Moving an existing JARVIS database requires a reviewed schema-scoped transfer with its migration history.
2. Use the existing Knex runner with the migration role and a TLS direct or session-pooler URL. From the workspace root run `pnpm --filter @jarvis/api db:status` and then `pnpm --filter @jarvis/api db:migrate`. Never apply from an API build or a request handler. The next migration is `202612050011_v1_production.cjs`. It adds the global briefing policy, retry and AI quota columns, reference indexes, article identity tombstones, and the bounded cleanup function. It preserves existing sources and private data. This migration is forward-only. For application rollback, redeploy the prior API while retaining the additive schema. Keep Cron paused while changing application versions.
3. Grant the API role the required JARVIS table and sequence privileges. For operator diagnostics through the API, grant `EXECUTE` on `jarvis.jarvis_cleanup(boolean, integer)` and its `jarvis.jarvis_article_retained(uuid, timestamptz)` helper. These functions are security-invoker, and the HTTP diagnostic calls only dry-run mode. Restrict access to the database cleanup operator and credentials. For pooled API connections set an appropriate role-level statement timeout, such as five seconds, and lock timeout after measuring on staging. Allow adequate time on the separate migration role for index builds and backfills. [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres)

## Configure the API on Vercel

Use the workspace project with `apps/api` as the Root Directory, include workspace files outside that directory, select Node.js 24.x, and use the NestJS framework detection. Verify the install uses the root pnpm lockfile. The service needs room for a 25-second bounded job plus database overhead. Configure an invocation limit of at least 30 seconds where the Vercel plan permits. Check the build logs and the deployment's actual function settings. [NestJS on Vercel](https://vercel.com/docs/frameworks/backend/nestjs)

| Variable | Configuration |
| --- | --- |
| `JARVIS_DATABASE_URL` | Required hosted PostgreSQL connection string for the independent API role, normally the Supabase transaction pooler. Use URL-encoded credentials and no query parameters. The driver uses TLS with certificate validation, a three-connection maximum per instance, and short acquisition timeouts. |
| `JARVIS_DATABASE_CA_BASE64` | Optional base64 PEM CA for the configured database endpoint when it needs a separate trust anchor. Verify the pooler hostname matches the endpoint certificate. |
| `JARVIS_JWT_SECRET` | Existing independent 64-hex account signing secret. Preserve the deployment's current value when upgrading. |
| `JARVIS_WEB_ORIGINS` | Exact HTTPS origins of the web client if deployed. Native Expo uses `EXPO_PUBLIC_API_URL` with the Vercel API origin. |
| `JARVIS_CRON_SECRET` | Independent 64-hex secret shared with the Supabase Vault entry. Keep it distinct from JWT, API provider, and database secrets. Enables internal job dispatch and the operator diagnostic route. |
| `JARVIS_AI_MODE`, `JARVIS_INFERHUB_API_KEY`, `JARVIS_AI_MODELS_JSON`, `JARVIS_AI_ROUTES_JSON` | Existing AI setup. Keep other purposes disabled while verifying Assistant. Use a consistent allowlist and budgets across deployments that share a database. |
| `JARVIS_RADAR_AI_ENABLED`, `JARVIS_RADAR_AI_RUNS_PER_DAY` | Defaults `false` and `1`. Advanced ranking also requires the model route and user consent. The hourly local pass never uses AI. |
| `JARVIS_BRIEFING_AI_ENABLED` | Defaults `false`. Optional excerpt selection also needs a configured route and consent. |
| `JARVIS_WEB_SEARCH_MODE`, `JARVIS_BRAVE_SEARCH_KEY`, `JARVIS_TOPIC_TRUSTED_HOSTS` | Brave is opt-in and separately budgeted. Supply only approved publisher hostnames for automatic registration. Other validated feeds need operator review. |
| `JARVIS_PUSH_MODE`, `JARVIS_PUSH_KEY`, `JARVIS_EXPO_PUSH_ACCESS_TOKEN` | Defaults to disabled. For Expo use an independent encryption key and the Expo access token if enhanced push security is on. Verify native token registration and device delivery on a configured build. |

Vercel or production mode suppresses NestJS timers even if local-loop flags are set. Automatic memory extraction is disabled in hosted execution. Manual memory management and retrieval still use their existing paths. `JARVIS_TOPIC_IMMEDIATE_MS` defaults to 9000. A value of 0 queues eligible topics for Cron without doing an inline pass.

## Supabase Cron setup

1. Once authorized, enable Cron, pg_net, Vault, and pgcrypto in the Supabase project. Confirm pgcrypto is installed in the `extensions` schema and Cron uses UTC. Create Vault entries named `jarvis_api_origin` and `jarvis_cron_secret`. Use the stable Vercel HTTPS API origin and the same secret configured on Vercel.
2. Deploy and check `GET /health`, an authenticated app request, and the service-protected `GET /internal/diagnostics` using the Cron secret in an Authorization bearer header. Keep that header out of logs and shell history. Smoke-test signature validation from an isolated Cron project.
3. Review and run [the Cron setup SQL](../ops/supabase/cron.sql) as a database operator authorized to read the Vault entries and execute cleanup. The SQL registers five HTTP jobs and one direct database cleanup. Timestamped, operation-bound HMAC signatures keep the raw secret out of the pg_net queue. The API accepts signatures for 90 seconds. Data-level leases and unique keys make repeated dispatch safe.
4. Verify `cron.job` names and expressions, `cron.job_run_details`, and HTTP outcomes separately. A successful Cron SQL record can mean the HTTP request was queued. Worker responses report outcomes, due backlog up to 1,001, and whether the deadline was reached. Compare the backlog and age across several runs. Staggering jobs helps freshness. Each reads committed inputs and independently handles overlap, missed ticks, and retries.

| Job | UTC schedule | Target |
| --- | --- | --- |
| Topic discovery | `45 * * * *` | `POST /internal/jobs/topics`, gated by eligible pending, retryable, or interrupted work and consent |
| Articles | `0 * * * *` | `POST /internal/jobs/discovery` |
| Radar | `10 * * * *` | `POST /internal/jobs/radar` |
| Proactive | `20 * * * *` | `POST /internal/jobs/proactive` |
| Notifications | `30 * * * *` | `POST /internal/jobs/notifications` |
| Cleanup | `0 20 * * *` | `jarvis.jarvis_cleanup(false, 1000)` directly in PostgreSQL |

Topic follow saves the private subscription immediately. Public consent and confirmation precede any outbound work. A request can finish resolution and coverage inline. When time remains it tries the first due source and refreshes local Radar. An interrupted request releases its owned job to pending, retaining search, model, and completed feed-inspection checkpoints. Expired claims recover through the same queue. Five automatic mappings are allowed per topic. Existing valid mappings and explicit operator approval are preserved.

## Briefing policy and retention

The global briefing hour is stored in `jarvis.jarvis_proactive_policy.briefing_local_time`. To change it, an operator can update the singleton row with a validated local time such as `'07:00'`. This invalidates cached due times and lets workers recalculate for each account timezone. The mobile client syncs the device IANA timezone after sign-in, on foreground, and after reconnecting. Daily work retries the same row within the local day up to three generation attempts. A previously started AI attempt falls back locally during recovery, preserving the ledger and preventing an ambiguous paid replay.

The direct PostgreSQL cleanup processes up to 1,000 rows per category on each daily call and emits sanitized counts. Before enabling it, inspect `select jarvis.jarvis_cleanup(true, 1000);`. Dry-run reports up to the batch size per category. When a category hits the cap repeatedly, review backlog and run further controlled batches. Feed entries and ordinary article rows age out after seven days. Unexpired briefing, notification, insight, or bookmark references retain the shared article row. Briefings expire after 30 days and completed polling logs after seven. Expired push history and revoked devices keep their existing retention windows. Tombstones keep only recently removed article identity hashes to prevent old feeds from recreating pruned content. Conversation history, memories, goals, projects, and plugin connections are outside this cleanup.

Operator diagnostics report relation sizes including indexes, database bytes, article and active-source counts, eligible job backlog, current UTC-day AI and search accounting, and a cleanup dry-run. Monitor relation growth and backlog before increasing per-run batch sizes. Default work is bounded to eight source polls, ten local Radar accounts and up to two advanced claims, five proactive accounts per scope, and five push sends per invocation. Tune only after measuring. Configure active source intervals for hourly polling where intended. The scheduler still honors each source's due time, Retry-After, and host limits.

## Deployment gates

Verify TLS and the real Supabase transaction pooler against a disposable Supabase environment before routing production traffic. Verify exact Vercel routes, signed dispatch, protected access, DNS and outbound provider availability, migrations, Cron job outcomes, InfoSec grants, and native Expo push separately. During handoff, keep the old local timers off and remove only the JARVIS V1 Cron jobs if a rollout must be paused.
