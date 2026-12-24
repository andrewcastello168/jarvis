# JARVIS V1 personal beta deployment

Start with one account, a dedicated Supabase project, one Vercel API, and an internal Android build. Keep recurring work in Supabase Cron. Start with a few RSS feeds, local Radar and deterministic briefings. Enable paid providers and native push one at a time after verifying the core flow.

Use the reviewed integration commit for each release. Git-triggered Vercel deployments are disabled in the repository root and both app roots. An approved operator can deploy the exact revision manually. Keep production migrations, Cron activation, and builds with production configuration behind that release decision.

## 1. Verify the release locally

From the repository root, use Node.js 24.22.3 and pnpm 11.25.0. Point the suite at the repository's disposable Compose database. Remove hosted variables from the shell and check both `apps/api/.env` and the root `.env` before running local tests.

```sh
pnpm install --frozen-lockfile
pnpm db:up
pnpm db:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build:api
pnpm --filter @jarvis/mobile exec expo export --platform all
```

The test suite isolates its schemas. Use a synthetic account and the mock AI and push adapters for local verification. The exported mobile bundles verify compilation. Signing, notifications, and other device behavior are checked separately.

## 2. Create a dedicated Supabase project

1. Create a JARVIS project in a region near the API. Use an isolated staging project or local rehearsal first. Keep existing applications on their own credentials and schema. Enable network access for the intended pooler and require SSL in Supabase.
2. From the database admin connection to the new project's `postgres` database, create roles and the schema. The operator in the examples is the Supabase database admin `postgres`. These statements apply to a fresh project. Review any existing JARVIS schema and migration metadata before using them with an existing database.

```sql
create role jarvis_migrator login noinherit nocreatedb nocreaterole nobypassrls;
create role jarvis_api login noinherit nocreatedb nocreaterole nobypassrls;
create schema jarvis;
revoke all on schema jarvis from public;
grant connect on database postgres to jarvis_migrator, jarvis_api;
grant usage, create on schema jarvis to jarvis_migrator;
grant usage on schema jarvis to jarvis_api;
alter role jarvis_migrator in database postgres set search_path = jarvis, pg_catalog;
alter role jarvis_api in database postgres set search_path = jarvis, pg_catalog;
alter role jarvis_api in database postgres set statement_timeout = '5s';
alter role jarvis_api in database postgres set lock_timeout = '2s';
```

3. Set different generated passwords through an admin `psql` session with `\\password jarvis_migrator` and `\\password jarvis_api`, or the approved credential store. Keep JARVIS out of exposed Data API schemas and keep the API role outside other applications' grants. Record the migration role separately from the application role.
4. Copy the hostname and database from the Supabase Connect panel. The API normally uses the shared transaction pooler on port `6543` with username `jarvis_api.PROJECT_REF`. The migration role uses a direct connection where available, or the shared session pooler on port `5432` as `jarvis_migrator.PROJECT_REF`. A direct connection uses `jarvis_migrator` without the project suffix. URL-encode the password and supply a PostgreSQL URI without query parameters. Keep the hostname for certificate verification. If a specific CA is needed, supply that PEM through `JARVIS_DATABASE_CA_BASE64`. Knex verifies the certificate and rejects a hosted role whose effective schema differs from `jarvis`. Use a fresh connection after changing role defaults. [Supabase connection options](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Custom pooler roles](https://supabase.com/kb/troubleshooting/tenant-or-user-not-found)

## 3. Rehearse, then apply migrations

### Read-only checks

`pnpm db:check` runs in a read-only transaction. It uses the API's environment order, with shell variables taking priority over `apps/api/.env` and then the root `.env`. It works before a build and needs no TypeScript runtime flags. The Nest application itself still requires the pinned Node 24 runtime.

The check reports table access for the current connection. Only roles allowed to read Knex metadata can see whether migration 19 is recorded. Keep metadata access restricted. The following query can also run under an authorized operator in Supabase SQL Editor.

```sql
select (select name from jarvis.jarvis_knex_migrations order by id desc limit 1) as latest,
       exists (select 1 from jarvis.jarvis_knex_migrations
               where name = '202612250019_intelligence.cjs') as applied_19,
       to_regclass('jarvis.jarvis_automations') as automations,
       to_regclass('jarvis.jarvis_automation_runs') as runs;
```

If the latest file is `202612240018_ai_routing.cjs`, `applied_19` is false and both tables are missing, verify the pending list with the migration role. For an 18 to 19 upgrade expect exactly `202612250019_intelligence.cjs`. If only one table exists, or the recorded migration and tables disagree, inspect the schema before proceeding. Never insert Knex history manually.

### Apply a reviewed upgrade

Knex migration commands retain their existing connection selection from the shell and root `.env`. Set `JARVIS_DATABASE_URL` for the migration role in the operator process explicitly. A successful check with the API role does not select a migration connection.

Use a reviewed, restorable backup before changing an existing installation. If the plan lacks a backup feature you need, create and restore a schema-scoped dump in a disposable database. Keep data dumps private and include `jarvis_knex_migrations` in the schema backup. Select the migration connection from the credential store in the current shell, then run the following from the workspace root only after approval for the selected database.

```sh
pnpm --filter @jarvis/api db:check
pnpm --filter @jarvis/api db:status
pnpm --filter @jarvis/api db:migrate
pnpm --filter @jarvis/api db:status
```

The check reports the role, schema and driver TLS. For a pooled connection it separately reports PostgreSQL-side TLS as observed behind the pooler. Check the migration history first. A database ending at `202612060012_cleanup_null_guard.cjs` needs `202612120013_personalization.cjs`, `202612200014_backgrounds.cjs`, `202612210015_management.cjs` and `202612220016_v2.cjs`. For newer databases verify the pending list first. Use Knex to apply pending files in order. Verify the topic catalog, the background dictionary and existing subscriptions. Keep earlier migration history intact. See [V1 Personalization](PERSONALIZATION.md).

After migration 19, run these grants as the **migration role**. In this deployment the database admin `postgres` schedules Cron and needs access to the JARVIS tables and cleanup function. Replace that role only if using another verified operator. Repeat the grants after any future migration that creates runtime tables.

```sql
grant select, insert, update, delete on all tables in schema jarvis to jarvis_api, postgres;
revoke insert, update, delete on table jarvis.jarvis_backgrounds from jarvis_api;
revoke insert, update, delete, truncate on table jarvis.jarvis_system from jarvis_api;
grant update (settings, routes, version, lapse_config) on table jarvis.jarvis_system to jarvis_api;
revoke update, delete, truncate on table jarvis.jarvis_admin_audit from jarvis_api;
grant usage, select on all sequences in schema jarvis to jarvis_api;
revoke all on table jarvis.jarvis_knex_migrations, jarvis.jarvis_knex_migrations_lock from jarvis_api;
grant execute on function jarvis.jarvis_cleanup(boolean, integer),
  jarvis.jarvis_article_retained(uuid, timestamptz) to jarvis_api, postgres;
```

Switch to the API role's pooler URL and run `pnpm --filter @jarvis/api db:check` again. Confirm the API can keep its schema under pooled connections and that table creation and writes to migration metadata are denied. Reserve DDL and migrations for the migration role. Keep the migration URL out of the Vercel project.

Use the [Admin Console runbook](ADMIN_CONSOLE.md) for the separate web deployment and the one-time owner command. Only the migration connection should be able to assign the owner ID. Verify that the API role can insert audit events and cannot alter them.

## 4. Configure and manually deploy the Vercel API

The API uses native ESM for NestJS 12 and jose. Keep the package manifest at `apps/api/package.json` in the deployment and preserve NodeNext compilation and explicit relative extensions. Knex configuration and migrations remain CommonJS. Remove any temporary `--experimental-require-module` workaround from `NODE_OPTIONS` while preserving unrelated options. If the logs show `ERR_REQUIRE_ESM` from `src/app.js`, check the deployed commit first. Redeploying a previous deployment reuses its source. Create a new deployment from the reviewed commit and verify `GET /health` returns HTTP 200 with `{"status":"ok"}`.

1. Create or verify the JARVIS API project. Set **Root Directory** to `apps/api`, enable inclusion of workspace files outside that directory, select **NestJS** and Node.js **24.x**, and enable Fluid Compute. Set the maximum duration to at least **30 seconds**. The API uses bounded 25-second worker passes with time for connection and response overhead. Vercel can select `src/app.ts` directly. Its default HTTP handler initializes Nest once per warm instance. `src/main.ts` exports the same handler and only starts a listener when executed directly. Check the deployed commit and root lockfile if logs report an invalid default export.
2. Set `ENABLE_EXPERIMENTAL_COREPACK=1` so Vercel honors the workspace's pinned pnpm version. Verify `11.25.0` in the build logs. If providing an install override, keep the frozen lockfile. Never put a database migration in a Vercel install or build hook. [NestJS on Vercel](https://vercel.com/docs/frameworks/backend/nestjs) · [Build configuration](https://vercel.com/docs/builds/configure-a-build) · [Git deployment controls](https://vercel.com/docs/project-configuration/git-configuration)
3. Enter the values below in Vercel's environment settings. Use the isolated connection and separate secrets in Preview. Keep hosted credentials out of branch source, build logs, client configuration, artifacts, and the shell history.

| Variable | First beta configuration |
| --- | --- |
| `JARVIS_DATABASE_URL` | Required. TLS pooler URI for the restricted API role. Knex uses a pool of up to three connections per function instance. |
| `JARVIS_DATABASE_CA_BASE64` | Optional base64 PEM trust anchor for the configured pooler endpoint. |
| `JARVIS_JWT_SECRET` | Required. Independent random 32 bytes encoded as 64 hex characters. Preserve it across compatible releases to retain sessions. |
| `JARVIS_CREDENTIAL_KEY` | Independent random 32 bytes in hex. Required for provider and personal keys saved through the UI. Store only in the API secret manager. |
| `JARVIS_CRON_SECRET` | Set before scheduling. Independent random 32 bytes encoded as 64 hex characters. Also set the Vault entry in step 5. |
| `JARVIS_WEB_ORIGINS` | Set to an empty value for native-only operation. For web, set the comma-separated exact HTTPS app origins and keep app and API on the same site so the strict refresh cookie works. |
| `JARVIS_AI_MODE`, `JARVIS_INFERHUB_API_KEY`, `JARVIS_AI_MODELS_JSON`, `JARVIS_AI_ROUTES_JSON` | Keep the environment fallback disabled when using [Admin-managed providers](CONSUMER_V2.md). The other variables support an existing InferHub deployment fallback. |
| `JARVIS_AI_USER_DAILY_MICROS`, `JARVIS_AI_USER_MONTHLY_MICROS` | Example small caps `100000` and `2000000` ($0.10 and $2). |
| `JARVIS_AI_APP_DAILY_MICROS`, `JARVIS_AI_APP_MONTHLY_MICROS` | Example small caps `200000` and `4000000` ($0.20 and $4). Check admission at your approved model's price and request size. Provider limits remain independent. |
| `JARVIS_RADAR_AI_ENABLED`, `JARVIS_BRIEFING_AI_ENABLED` | Keep both `false` initially. Radar and daily briefings run with local selection. |
| `JARVIS_WEB_SEARCH_MODE`, `JARVIS_BRAVE_SEARCH_KEY`, `JARVIS_TOPIC_TRUSTED_HOSTS` | Begin with `disabled`. Use `brave` and a restricted server key only for approved public source discovery. Leave trusted hosts empty until reviewing candidates and publication rights. |
| `JARVIS_SEARCH_DAILY_LIMIT`, `JARVIS_SEARCH_ACCOUNT_LIMIT`, `JARVIS_TOPIC_SEARCH_QUERIES` | Example first-beta limits `4`, `2`, and `1` respectively. Search has its own accounting separate from AI. |
| `JARVIS_PUSH_MODE`, `JARVIS_PUSH_KEY`, `JARVIS_EXPO_PUSH_ACCESS_TOKEN` | Begin with `disabled`. For native delivery choose `expo`, use an independent 64-hex encryption key, and supply the Expo access token if Enhanced Push Security is enabled. Preserve the encryption key while registered device tokens still depend on it. |
| `JARVIS_LAPSE_MODE`, `JARVIS_PLUGIN_KEY` | Keep the environment fallback disabled for Admin-managed Lapse. Configure an independent, stable 64-hex plugin key and the credential key on the backend. Follow [OAuth registration](LAPSE_INTEGRATION.md) before enabling access. |

Use a password manager or secret generator for each 64-hex key. The environment defaults and model schema are in `.env.example` and [AI Engine](AI_ENGINE.md). Hosted mode disables in-process timers and automatic memory extraction. Manual memory and relevance retrieval remain available.

4. Set an edge rate limit for the `/auth` routes before making the API public. After creating the personal account, deny `POST /auth/register` at the edge until more testers need accounts. Keep signed `/internal/jobs/*` reachable from Supabase. Express' current auth limiter is process-local, so the edge rule is important for a serverless rollout. If Deployment Protection is configured, verify the API is reachable by your signed-in app and pg_net without embedding a Vercel bypass token in the mobile app. [Vercel WAF rules](https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules) · [Rate-limiting limits](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)
5. From the reviewed checkout, link the selected JARVIS Vercel project using the Vercel CLI, then make an explicit Preview deployment. Confirm the linked project, team, and environment before choosing the production target. Run the smoke checks below against Preview. Deploy to the approved stable API origin when authorized, using `vercel --prod` from the linked checkout. Pin that stable origin in the mobile build and Vault. [Vercel CLI](https://vercel.com/docs/cli)

## 5. Register sources and configure Supabase Cron

1. Start with one or two operator-reviewed HTTPS feeds that permit excerpt collection. With the target connection and API configuration selected in the operator shell, run `pnpm --filter @jarvis/api discovery register /absolute/path/to/reviewed-feeds.json`. Follow the [source file format](discovery-sources.example.json). Start at a 3600-second interval and use the default lightweight collection. Test a bounded poll, then observe conditional requests and article reuse. [Discovery Engine](DISCOVERY_ENGINE.md)
2. Enable Supabase Cron, pg_net, Vault, and pgcrypto. Check that Cron interprets expressions in UTC and that pgcrypto is installed in the `extensions` schema. In the Supabase Vault UI, add `jarvis_api_origin` with the stable HTTPS API origin without a trailing slash and `jarvis_cron_secret` with the matching server signing secret. Keep Vault values out of SQL text, logs, and source control.
3. Before activating schedules, use the diagnostics endpoint and a signed smoke call. Review [the checked-in Cron registration SQL](../ops/supabase/cron.sql). Run it as the Supabase operator authorized to read the Vault entries and run cleanup. It installs only JARVIS schedules. The dispatcher sends a timestamped HMAC per route and does not transmit the raw Vault secret to pg_net.

All six named Supabase Cron entries check every minute (`* * * * *`). Database due times, enabled flags and leases decide whether a tick dispatches a signed HTTP request. The job schedule in PostgreSQL controls the following initial intervals.

| Job | Default eligibility | Dispatch |
| --- | --- | --- |
| RSS collection | 60 minutes | `POST /internal/jobs/discovery` with source-specific due times |
| Radar | 60 minutes | `POST /internal/jobs/radar` |
| Proactive | Every minute | `POST /internal/jobs/proactive` when a briefing or alert is due |
| Notifications | Every minute | `POST /internal/jobs/notifications` for due sends, receipts or expired leases |
| Topic discovery | New demand each minute, incomplete coverage after 120 minutes | `POST /internal/jobs/topics` with eligible work and consent |
| Cleanup | 1440 minutes | `POST /internal/jobs/cleanup` runs the existing bounded PostgreSQL cleanup |

After migration 17 and the API upgrade, reapply all six named schedules. The minute checks also serve coalesced manual requests and idle heartbeat probes. Only an automatic run updates the heartbeat. See [V2 acceptance](V2_ACCEPTANCE.md) for staging evidence and limitations. Check `cron.job` for a single active entry per name. The deployment must support one-minute checks for arbitrary local minute schedules. Verify job history and HTTP responses with a controlled delivery at a time such as 07:13 in the selected IANA zone. New demand, retries and expired leases can be picked up on the next check. Incomplete coverage becomes eligible two hours after the last completed pass. The hosted topic worker processes at most two jobs per invocation. Successful periodic passes may incur new search costs within existing daily quotas. Leave external search disabled until reviewed.

The preferred local delivery time determines eligibility. Worker capacity, timeouts, cold starts, quiet hours, provider delays and backlog can delay delivery. A configured signing secret alone cannot activate Cron. Monitor signed job outcomes and the diagnostic backlog. A deployment with a coarser cadence processes work on its next available pass.

Before registration, test one signed route with this command. Load `JARVIS_CRON_SECRET` and the approved `JARVIS_API_ORIGIN` from your secret store first. Use the isolated beta endpoint with paid providers disabled.

```sh
node --input-type=module <<'JS'
import { createHmac } from 'node:crypto';
const origin = new URL(process.env.JARVIS_API_ORIGIN);
const key = process.env.JARVIS_CRON_SECRET ?? '';
if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || !/^[a-fA-F0-9]{64}$/.test(key)) {
  throw new Error('Set the approved HTTPS origin and Cron secret.');
}
const path = '/internal/jobs/radar';
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac('sha256', Buffer.from(key, 'hex'))
  .update('POST ' + path + ':' + timestamp).digest('hex');
const response = await fetch(new URL(path, origin), {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(30000),
  headers: { 'X-Jarvis-Cron-Timestamp': timestamp, 'X-Jarvis-Cron-Signature': signature },
});
console.log('Radar worker HTTP ' + response.status);
if (!response.ok) process.exitCode = 1;
JS
```

Confirm both the Cron run and the HTTP worker's outcome. A successful SQL run can mean the HTTP work was queued. A manual dispatcher call returns a pg_net request ID. Inspect that request's HTTP outcome in the pg_net response metadata and confirm committed effects in JARVIS. All workers tolerate overlap and missed ticks. [Supabase Cron](https://supabase.com/docs/guides/cron) · [pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)

## 6. Build the mobile beta

1. In `apps/mobile/.env.local`, set `EXPO_PUBLIC_API_URL` to the approved HTTPS API origin. A preview can use a separate API. Set the same public value in EAS's Preview environment for remote builds. `EXPO_PUBLIC_*` values are embedded in the app. Keep provider keys, database credentials, JWT secrets, and push credentials server-side or in the Expo credentials service.
2. For a local native development build, install Android Studio or Xcode, then run the command from `apps/mobile` for the test device. Use the correct API host if working against a local development server. The native Voice and push integrations need a native build.

```sh
pnpm exec expo run:android --device
pnpm exec expo run:ios --device
```

3. Choose your permanent Android package and iOS bundle identifier in the Expo config. Link the app to your own Expo project with `pnpm dlx eas-cli@latest init` from `apps/mobile`. Keep the attributed EAS project ID in Expo config, or provide `EXPO_PUBLIC_EAS_PROJECT_ID` as a public build value. Configure Android Firebase/FCM V1 and, for iOS, Apple signing and APNs. Hand the launch credentials to EAS, and keep any local service-account file out of Git. Apple device signing may require an Apple Developer account and registered devices. [Expo push setup](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo credential settings](https://docs.expo.dev/app-signing/app-credentials/)
4. Run the checked-in internal preview profile when authorized. It pins the workspace toolchain. Start with the Android APK for one device. An iOS preview uses the operator's registered devices and signing setup.

```sh
pnpm dlx eas-cli@latest build --platform android --profile preview
pnpm dlx eas-cli@latest build --platform ios --profile preview
```

Run EAS from the app directory as described in [Expo monorepo builds](https://docs.expo.dev/build-reference/build-with-monorepos/) and [the build profile reference](https://docs.expo.dev/eas/json/). Record the tested artifact and Git SHA. An API-origin change requires a new build unless you have approved and configured a compatible EAS Update workflow.

## 7. Smoke-test the beta

Use disposable data until these checks pass.

| Check | Expected evidence |
| --- | --- |
| API and auth | `GET /health` returns 200. Protected reads without a session return 401. Registration, onboarding, logout and relaunch work on the test account. Profile and followed channels persist. Verify a second test account cannot read the first account's data. |
| Internal jobs | An unsigned or invalidly signed call returns 401 once the Cron credential is configured. A signed call is accepted. Use the Vault dispatcher for this check and keep the signature out of logs. |
| RSS and Radar | A registered feed yields recent metadata. Another poll with the same content creates no duplicate, and a known topic shows existing articles immediately. Local ranking updates Radar without a paid call. |
| Brave Search | After enabling a limited key and granting account and per-topic consent, follow a controlled public topic with missing coverage. Observe the recorded search request, source validation or review state, and reuse on repeat requests. Disable Brave again if discovery is unnecessary for the personal beta. [Brave Web Search](https://api-dashboard.search.brave.com/documentation/services/web-search) |
| InferHub | With an approved streaming route and capped budget, send one synthetic prompt. Confirm streaming, persisted history, cancellation, and a correct usage entry. Keep memory and other AI routes off for the first paid test. [InferHub API](https://inferhub.dev/docs) |
| Daily briefing and alerts | Enable morning briefings and Radar alerts for the test account. Run a due pass within its IANA timezone policy or queue a manual briefing. Verify the saved content and in-app inbox. Repeat the pass to check deduplication. Default briefing policy is around 07:00 local, with execution at the next eligible Cron pass. |
| Expo Push | Enable permission and push from the signed build. Verify token registration, notification job, receipt, display, deep link, and revocation on logout. Keep alerts generic on the lock screen by default. A provider receipt acknowledges delivery to the platform service. Verify actual display on the handset. [Expo sending and receipts](https://docs.expo.dev/push-notifications/sending-notifications/) |
| Retention | Inspect `select jarvis.jarvis_cleanup(true, 1000);`. In a disposable environment, confirm real cleanup preserves bookmarks and unexpired briefing, notification and insight references. |

## 8. Monitor costs and health

Use `GET /internal/diagnostics` with the Cron secret as a bearer credential from a private operator session. The endpoint reports relation sizes including indexes, database size, article counts, eligible job counts, AI reservations and charges, Brave requests, and cleanup dry-run counts. Keep the credential out of request logs and shell history. AI accounting uses USD micros. Compare the ledger with the provider's billing history. Review old reservations and ambiguous outcomes before retrying anything paid.

Check Vercel function duration and cold-start errors, Supabase storage and pooled connection limits, Cron and pg_net outcomes, and the age of pending work. Start with one account and the existing limits. Topic source discovery allows up to five automatic mappings. Default work per invocation includes eight source polls, ten local Radar accounts, five proactive accounts per scope, and bounded push delivery. Investigate repeated backlog, timeouts, or cleanup caps before increasing limits. Keep full article content disabled unless intentionally approved and monitor independent provider usage caps.

## 9. Pause and roll back

1. Pause JARVIS Cron using the operator and an exact job list. This removes only the six schedules created in step 5. Already queued HTTP requests may still finish. If needed, disable the Cron credential on the API before bringing an earlier version online.

```sql
select cron.unschedule(jobid)
from cron.job
where jobname in ('jarvis-v1-topics', 'jarvis-v1-discovery', 'jarvis-v1-radar',
                  'jarvis-v1-proactive', 'jarvis-v1-notifications', 'jarvis-v1-cleanup');
```

2. Disable the affected AI, search, or push provider if the issue is isolated to one integration. For an application regression, promote the last compatible successful Vercel deployment and verify the mobile API contract. Keep the current schema and Knex history. The forward-only migrations make `db:rollback` unsuitable for a V1 release rollback.
3. If data restoration is required, restore the backup to an isolated database, verify data and history, and obtain approval before switching traffic. Preserve the earlier mobile artifact until the new beta passes device checks.
4. Before resuming, repeat auth, signed dispatch, and relevant smoke checks. Reapply the reviewed schedule and monitor the first full cycle. [Vercel deployment rollback and management](https://vercel.com/docs/deployments/managing-deployments)
