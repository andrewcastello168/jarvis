# JARVIS Mobile and Admin Console

## What changed

Previously a single Expo client used environment-selected InferHub routes, operator commands and signed jobs. Account management and a privileged UI were missing. The older Supabase Cron expressions also checked delivery only every five minutes. The current clients share NestJS, Knex, topic IDs, authentication, article storage, feedback, notification delivery and the transactional AI ledger. The interactive HTML prototypes are visual references only.

The Expo client opens Radar after onboarding and on subsequent sign-ins. Briefing, Assistant and Settings are separate tabs. Settings includes background, followed topics, delivery, system/light/dark themes, Voice, Integrations → Lapse, AI access, the personal workspace, the dashboard, sign-out and account deletion. Existing accounts keep their previous theme, profile, subscriptions and local schedule. The web console is a separate static build with no direct PostgreSQL access.

## Installation and bootstrap

1. Use the migration connection and [production checklist](PRODUCTION_V1.md). Check current migration history before applying pending files. Migration 15 adds roles, encrypted credentials, access and quota fields, topic pause state, job schedules and run history, a system policy row and an audit log. Existing users start as ordinary users with managed AI access. Retain the backup and migration history. Migration 16 adds profile signals, scoped OAuth challenges, observed connection tests and durable run requests. Plan a forward upgrade and retain the schema on an application rollback.
2. Apply the runtime grants after migration. Verify that the API role cannot update the singleton owner ID or edit previous audit records. Keep the migration connection off the API host. Keep the JARVIS schema outside Supabase's exposed schemas.
3. Start the API and register the intended owner through ordinary JARVIS signup, or use an existing active account. Verify the UUID and normalized email with the trusted operator. Signup order never grants privileges.
4. Use a trusted shell with only the intended deployment selected. Inject the migration connection and temporary `JARVIS_OWNER_ID`, `JARVIS_OWNER_EMAIL` and `JARVIS_OWNER_PASSWORD` through secure environment injection. Use the account's current password. Keep these values out of repository files, command arguments, build output and runtime deployment settings. Run `pnpm --filter @jarvis/api owner:provision`. Remove all bootstrap variables and the migration connection from the shell immediately afterwards.
5. Sign back in. The command checks the existing Argon2 hash inside a locked transaction, binds the singleton to the chosen account, revokes all its old sessions and records the event. Concurrent and repeat attempts fail. No web bootstrap endpoint exists. The protected owner cannot be removed, demoted or suspended. Secure its credentials and maintain an operator recovery process.
6. For development run `pnpm dev:api` and `pnpm dev:admin` in separate terminals. Open `http://127.0.0.1:8092`. For production build the separate `apps/admin` site with `pnpm build:admin` at workspace root and publish only `apps/admin/dist`. Set `JARVIS_ADMIN_API_ORIGIN` to the exact HTTPS API origin at build time, or omit it behind a same-origin reverse proxy. Include the console origin in `JARVIS_WEB_ORIGINS`. Keep HTTPS clients and API on the same site for refresh cookies. Protect the console with HTTPS and anti-framing headers. The web client holds the access token in memory and rotates the existing HTTP-only refresh cookie. The proxied console has its own host-only refresh cookie.

### Admin on Vercel

1. Import the same repo as a separate project with root `apps/admin`, preset Other, Node 24.x, workspace files included and default build settings. Keep system environment variables exposed so `VERCEL=1` selects the same-origin build. Set `ENABLE_EXPERIMENTAL_COREPACK=1` and `JARVIS_ADMIN_API_ORIGIN` to the exact production HTTPS API origin without a path or trailing slash. Never add backend secrets to Admin.
2. Deploy from the updated main commit. Automatic Git deployments are disabled. The middleware rewrites login, refresh, logout, `/admin/*` and `/health` to that API. Requests count towards Vercel usage. Keep the Lapse callback on the API domain.
3. Add the exact HTTPS console origin to the API project's comma-separated `JARVIS_WEB_ORIGINS`, preserving trusted existing entries. Redeploy the API. Never whitelist arbitrary preview domains.
4. Check `/health` on the console domain, sign in, reload `/users`, sign out and reload. The browser should call the console host throughout. A 403 on login usually means an origin mismatch. Verify that the cookie is host-only, Secure, HttpOnly, SameSite Strict and scoped to `/auth`. Rebuild Admin after changing the upstream origin.

Run `node --test ops/tests/admin-proxy.test.cjs` for policy tests. To exercise the rewrite locally with the isolated browser suite below, build Admin with `VERCEL=1 JARVIS_ADMIN_API_ORIGIN=https://backend.example.test pnpm build:admin`, then run `CHROMIUM_PATH=/usr/bin/chromium node ops/tests/interfaces.cjs --admin-only --admin-proxy` without VERCEL set. The test adapter routes only to the loopback API. Rebuild normally for local development.
7. Manage subsequent accounts in Users. Role changes and suspension revoke existing sessions. New users register through JARVIS when registration is enabled. Keep at least one operator able to authenticate before closing registration.

## Start news and briefings

With a migrated workspace, use `pnpm dev:news` as the local API process and run `pnpm dev:admin` separately. Source discovery automatically connects eligible subscriptions to supported publisher feeds. **Topics & Sources → Set up feeds** remains available for manual selection. A whole-feed link accepts every eligible story for its selected topic. Leave this option off for general-purpose feeds. [Local activation and checks](DISCOVERY_ENGINE.md#get-news-into-radar-from-admin)

The optional `wholeFeed` boolean on `POST /admin/sources` applies only to the submitted source and topic. Omitting it leaves existing whole-feed choices unchanged. A successful response includes the source `id`, newly imported article count `imported` (null for existing sources), and `recent`, the number of articles attributed to this source in Radar’s time window. User preferences, ranking, filtering and feedback can further restrict the visible stories.

## Console navigation

After sign-in, `/` opens AI Engine Overview. Model Routing, Model Library, Providers, Playground, Request Logs and Usage & Costs have their own paths. The Workspace group includes the service overview at `/overview`, Users at `/users` and the other management pages. Click the account name to open System Settings or sign out of this session. On phones use the top-left navigation button and the account at the top right.

Legacy links such as `/#ai` and `/#users` resolve to `/` and `/users`. The development server uses the same page list as `apps/admin/vercel.json`. On another static host, rewrite those paths to `/index.html`, serve the generated scripts and CSS from the site root and leave API paths untouched.

If an older API is still running, stop it and restart both `pnpm dev:api` and `pnpm dev:admin` from the updated checkout. Starting Admin alone only rebuilds the static client. See [migration 18](AI_ENGINE.md#admin-workspaces-and-routing-migration-18) for database readiness.

## Access and API contracts

| Capability | User | Admin | Owner |
| --- | --- | --- | --- |
| Read or edit own profile, schedule and authorized AI key | Yes | Yes | Yes |
| Password-confirmed self-deletion | Yes | Yes | Protected |
| Overview, registry, usage, job history and audit reads | No | Yes | Yes |
| Manage regular user access, quotas, suspension and sessions | No | Yes | Yes |
| Assign admin, manage other admins and change global policy | No | No | Yes |
| Configure providers, test catalogs and route models | No | No | Yes |
| Change global Lapse availability and test the issuer | No | No | Yes |
| Manage topics, source validation and shared job operations | No | Yes | Yes |

The API checks the current account and session on every request. Privileged mutations recheck access inside a transaction. Account IDs on self-service endpoints come from the session. Audit records store action, actor, target and selected metadata. They omit messages, passwords, key values and model responses. Account deletion removes the profile, personal credentials and related data through existing foreign keys. Aggregate usage records, audit identifiers and restricted backups may remain.

| Endpoint | Behavior |
| --- | --- |
| `GET /admin/overview`, `GET /admin/users`, `PATCH /admin/users/:id` | Operational counts, account search, access, role and quota edits, revocation |
| `GET /admin/usage?days=7`, `GET /admin/audit` | Ledger breakdown by user and workload, searchable audit history |
| `GET /admin/ai`, `PUT /admin/ai/providers/:vendor`, `POST /admin/ai/providers/:vendor/test` | Redacted catalog, vendor configuration and a catalog request without inference |
| `PUT /admin/ai/routes/:purpose` | Explicit provider/model, off or inherit for a feature or global default |
| `GET /admin/system`, `PUT /admin/system` | Registration, BYOK, recommendation, subscription, daily briefing and article retention policies |
| `GET /admin/topics`, `POST /admin/topics`, `POST /admin/topics/:id/discover` | Canonical topics, aliases, discovery pause and queue requests |
| `GET /admin/publisher-feeds` | Ordered public feed suggestions shared with Source discovery |
| `GET /admin/sources`, `POST /admin/sources`, `PATCH /admin/sources/:id` | Validated public feeds, topic associations and polling state |
| `POST /admin/topics/merge` | Preview with source and destination IDs, then confirm with the matching digest. Active duplicates are consolidated transactionally. |
| `GET /admin/integrations`, `PUT /admin/integrations/lapse`, `POST /admin/integrations/lapse/test` | Availability and observed issuer health without personal OAuth data |
| `GET /admin/jobs`, `PUT /admin/jobs/:name`, `POST /admin/jobs/:name/run` | Schedules, queued requests, automatic checks and recent counters |
| `GET /account/access`, `DELETE /account` | Protection status and password-confirmed self-deletion with explicit DELETE confirmation |
| `GET /ai/config`, `PUT /account/credential` | Account mode, available provider names and personal key replacement or removal |
| `GET /radar/feed`, `PATCH /radar/feedback/:id` | Each article includes the account's saved state, using the existing bookmark action |

## Provider configuration

Set a dedicated random 32-byte `JARVIS_CREDENTIAL_KEY` encoded as 64 hex characters in the API secret manager before storing API keys. AES-256-GCM binds each credential to its provider and, for user keys, its account. Preserve this secret across releases. Before rotation plan to re-enter all keys or perform a reviewed re-encryption. The console accepts the fixed InferHub, OpenAI, Google and Anthropic origins and separate public HTTPS OpenAI-compatible endpoints. See [migration 17 and provider configuration](CONSUMER_V2.md). The Anthropic compatibility endpoint is limited to chat. Validate vendor capabilities and published model IDs and prices before enabling paid traffic. New InferHub models use **Standard · No bid** with provider pricing. Actual charges may exceed the local reservation. Select **Fixed bid** or **Automatic bid** to set limits. Existing settings are preserved. See [InferHub pricing](AI_ENGINE.md#inferhub-pricing). All Admin price inputs use USD per million tokens. The server stores integer micro-US dollars per million tokens. A successful catalog check does not prove model inference works.

An explicit feature route precedes the global default. Inheritance without a default falls back to deployment routes. An off route prevents inference. Enabling a console route can enable a paid provider even when the environment fallback is disabled. Feature flags, permission checks, consent, input bounds, concurrency and per-minute limits still apply. Managed token and request quotas are per UTC day. Each reservation holds maximum input and output until usage settles. Personal key calls use the user's encrypted key only for the same provider, with separate ledger attribution and no debit to the managed budget. Missing or unavailable personal credentials fail closed. Switching away from personal access removes the saved key.

## Jobs and constraints

Install [the named Supabase Cron jobs](../ops/supabase/cron.sql) after the API upgrade. Use Vault and confirm pg_net responses. Check that `cron.job` has six unique active names and that the platform permits one-minute execution. Confirm an actual test briefing and receipt in the selected timezone. A signing secret only configures authentication. It does not install or monitor Cron.

Each scheduled or console run goes through the same operation lease, with item-level claims and retry handling. Hosted invocations have a 25-second work budget and a 90-second operation lease. Cleanup retains 30 days of job history. Only public coverage with no explicit opt-out can reuse local evidence without consent. External processing needs an active consenting subscriber. A manual request waits for a running scheduler, coalesces on the schedule row and retries up to three attempts on worker errors. Monitor the last three automatic backlog samples for growth. A pause on a topic stops discovery while existing shared sources can still serve others. Per-source polling, batch limits, backoff and provider availability can delay new material. A scheduled minute is a dispatch target. Quiet hours, queues and push providers can delay arrival.

The local calendar date and IANA zone determine eligibility. The earlier matching instant wins on a repeated hour. A missing minute moves to the first valid minute after the gap. The unique daily record prevents duplicate automatic generation. Users choose any of the 1,440 minutes and can turn push off independently.

Use native development builds to verify speech and device push. [Lapse](LAPSE_INTEGRATION.md) supports OAuth read access and optional individually confirmed changes. Verify the deployed issuer and granted scopes before enabling writes. Production rejects mock AI, web search, push and Lapse settings.

## Reproducible local verification

Use Node 24 and the dedicated Compose database. Leave `JARVIS_DATABASE_URL` unset and provide local credentials per README. Run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build:api`.

The optional browser suite uses the pinned Playwright Core dev dependency. Set `CHROMIUM_PATH` to the local Chromium executable if necessary. Build Admin with `JARVIS_ADMIN_API_ORIGIN=http://127.0.0.1:3102` and `pnpm build:admin`. Export Expo Web with `EXPO_PUBLIC_API_URL=http://127.0.0.1:3102` and `pnpm --filter @jarvis/mobile exec expo export --platform web`. Run `pnpm test:interfaces` with ports 3102, 8091 and 8092 free. Set `JARVIS_TEST_WEB_DIST` for a different export path and `JARVIS_UI_SCREENSHOTS` for optional captures.

The suite creates and drops its own local schema, uses restricted synthetic data, blocks external browser traffic and covers registration through deletion, generated briefings, Lapse permissions, Voice navigation, theme changes and the nine management pages. Rebuild with the intended deployment origins before release.
