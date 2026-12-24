# JARVIS consumer V2

This revision builds on the existing Expo client, responsive TypeScript Admin site, Nest API, Knex migrations, PostgreSQL roles and signed jobs. The four mobile tabs are Radar, Briefing, Assistant and Settings. A workspace owner manages credentials and routing in the separate Admin site.

## Local development

Use Node 24.22.3, pnpm 11.25.0 and Docker Compose. In a new local checkout make sure the shell, root `.env` and `apps/api/.env` contain no hosted `JARVIS_DATABASE_URL`, Vercel or production overrides. The API loads its own file before the root file. Run in Bash at the workspace root.

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
test -f .env || cp .env.example .env
node --input-type=module <<'JS'
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
let text=fs.readFileSync('.env','utf8');
for (const name of ['JARVIS_JWT_SECRET','JARVIS_CREDENTIAL_KEY','JARVIS_PLUGIN_KEY']) {
  if (text.split(/\r?\n/).some(line=>line.startsWith(name+'=') && line.slice(name.length+1).trim())) continue;
  const entry=name+'='+randomBytes(32).toString('hex');
  const empty=new RegExp('^#? *'+name+'=[ \\t]*$','m');
  text=empty.test(text)?text.replace(empty,entry):text.trimEnd()+'\n'+entry+'\n';
}
fs.writeFileSync('.env',text);
JS
pnpm db:up
pnpm db:check
pnpm --filter @jarvis/api db:status
pnpm --filter @jarvis/api db:migrate
pnpm build:api
```

Start the following commands in three separate terminals. The first command runs the four existing worker timers inside the local API process. Approved public feeds can make outbound requests. Keep search, AI and push disabled until configured.

```sh
NODE_ENV=development JARVIS_DISCOVERY_SCHEDULER=true JARVIS_TOPIC_SCHEDULER=true JARVIS_RADAR_SCHEDULER=true JARVIS_PROACTIVE_SCHEDULER=true pnpm dev:api
pnpm dev:admin
EXPO_PUBLIC_API_URL=http://127.0.0.1:3100 pnpm --filter @jarvis/mobile web
```

Open the Expo web app on `http://127.0.0.1:8088` and Admin on `http://127.0.0.1:8092`. To use Expo on a device, point `EXPO_PUBLIC_API_URL` at a reachable HTTPS API and use `pnpm dev:mobile`. Use a signed development build for native recognition and push. The API listens on loopback by default.

Register a separate development user in Mobile. To bootstrap a **fresh** local workspace, register its intended owner, verify their UUID and email in the selected database and inject `JARVIS_OWNER_ID`, `JARVIS_OWNER_EMAIL` and `JARVIS_OWNER_PASSWORD` in a private operator shell. Run `pnpm --filter @jarvis/api owner:provision`, unset all three variables, then sign in again. Existing owners continue using their credentials. Only the one-time verified operator command can bind the initial owner. Use Users for subsequent assignments.

To repeat onboarding without affecting accounts, run the disposable interface suite below, or register another distinct account on this local database. Editing an existing profile preserves onboarding history.

## AI Engine

1. Set the independent 64-hex `JARVIS_CREDENTIAL_KEY` on the API once. Keep `JARVIS_AI_MODE=disabled` for a console-only deployment. This setting controls the environment fallback. Enabled routes in the database work independently. Keep the encryption key stable across deployments.
2. Sign in as owner with managed AI access. Choose **AI Engine → Providers → Add provider**. Select a built-in provider or Custom OpenAI-compatible. The latter requires a public HTTPS API root including its version path. The server adds `/models` and `/chat/completions`. Use a bearer token or the `api-key` header according to the service. Enter supported organization, project, retry and temperature settings. Keep unsupported optional fields blank. Supply the credential, enable the provider and save. A saved configuration has no inference proof yet.
3. Choose **Test connection** or **Refresh models**. Both check the catalog without running inference. In **Model Library → Add model**, select the provider and type in Model ID. Select a result below the input using touch or Arrow Down and Enter. If discovery is unavailable, enter an exact published ID. Check the shared model impact list before editing settings.
4. Enter supported capabilities, timeout in milliseconds, token limits and the output parameter. Verify the input and output rates in USD per million tokens. For InferHub choose Standard or set fixed or automatic bids. Only a confirmed low-bid refusal increases an adaptive bid. A capacity refusal never increases the bid. Catalog prices can be unavailable independently of bid limits. Saving a credential or changing connection options invalidates the catalog snapshot.
5. Use **Test** on a model or open **Playground** to compare up to four models sequentially. Each test can incur a charge. Use non-sensitive prompts. A saved-route test runs a plain completion through the selected policy. It does not run the background task or include any user's private context. Review **Request Logs** for trace details, billing status and CSV export.
6. Open **Model Routing**. Set **Global default** or choose a feature. General Assistant supports both streaming and completed chat. The global route and structured features require JSON schema support. Use **Use global** to remove a feature override. **Reset to deployment** removes the global override. Turning off a route blocks its use. An empty maximum attempts field allows all enabled models. The optional route timeout is shared by the chain. Individual model deadlines can end execution sooner.
7. Add compatible fallback models, reorder them by dragging or using the arrow buttons and select eligible refusals. Review cross-provider data sharing before saving. **Simulate route** evaluates hypothetical outcomes locally at no cost. Only a confirmed unbilled refusal without output can advance a managed request. An accepted stream, ambiguous outcome, exhausted bid ceiling or cancellation stops the chain. Personal keys stay with their original provider. Replace dependent routes before disabling or retiring a provider.
8. Keep `JARVIS_BRIEFING_AI_ENABLED` and `JARVIS_RADAR_AI_ENABLED` in sync with workspace policy and user consent. Without generated text, Briefing can produce a labeled factual digest from authorized records. Native speech operates through the device. There are no hosted speech or embedding model routes.

## InferHub verification and setup

The inherited adapter uses OpenAI-style model discovery and chat completions with optional InferHub bid ceilings and capacity handling. The [official documentation](https://inferhub.dev/docs) and [API page](https://inferhub.dev/docs/api) returned HTTP 403 to the review environment. Current compatibility has **not** been independently confirmed. The following describes the implemented contract. Verify it against the current vendor console before sending a key.

1. Confirm the vendor lists the existing API root `https://api.inferhub.dev/v1`, Bearer authentication, `GET /models`, and `POST /chat/completions`. Check bid headers and strict status semantics before enabling bids. If those differ, keep the preset disabled. Only use a custom root if its documentation explicitly supports the compatible contract.
2. In **AI Engine → Providers → Add provider**, choose **inferhub** or configure the existing entry. The preset pins the URL. Enter the server key, choose Bearer, enable and save. A console-managed credential takes precedence over a legacy environment key.
3. Test connection and refresh models. Choose the exact ID returned by the catalog. Keep any slash and prefix present in the ID. Leave single names unchanged. Verify capabilities and save. In **Model Library → Settings → InferHub pricing**, choose **Standard · No bid** to omit bid headers. This is the default for new models. Existing models keep their current settings. For an ordinary streaming request, enable **Streaming chat** and leave **Request stream usage** off. A token limit still applies. Standard charges can exceed the local reservation. For greater control choose **Fixed bid** or **Automatic bid** and enter both limits in USD per million tokens. Do not infer structured output support from model discovery.
4. Send a non-sensitive test prompt. Only a successful provider response verifies inference. Assign the route and test Assistant. Check the actual provider usage and Admin logs before enabling scheduled AI work. No live account, rate or model is supplied here.

Only **Automatic bid** starts each request with a low offer for the same model. The default input/output limits per million tokens progress from $0.01/$0.04 through $0.05/$0.20 and $0.10/$0.40 to $0.20/$0.80. These are JARVIS policy defaults. The market can be more expensive or cheaper. A higher offer requires an explicit HTTP 402 `no_provider_under_bid` rejection. If the last offer is refused, review the limits or select a different model. **Capacity retries** controls a separate retry for explicit HTTP 429 `capacity_saturated` responses. A `no_capacity` response means there were no available offers. JARVIS will hold the budget and stop. Check billing before retrying. See [pricing and admission](AI_ENGINE.md#inferhub-pricing).

Deploy the updated API and workers before saving settings with the updated Admin Web. The flag lives in existing model capabilities. No migration or new secret is required. No mobile update is required.

## Sources, Lapse and delivery

- Use **Topics & Sources** for canonical names and aliases. In Sources add a reachable, approved public RSS, Atom or JSON Feed 1/1.1 HTTPS endpoint, associate a topic, and set the polling interval. The live validator must parse the endpoint before registration. **Sync** schedules collection by the existing worker. Inspect last attempt, last success, delay and article count. There is no arbitrary authenticated publisher API interpreter. Automatic search needs `JARVIS_WEB_SEARCH_MODE=brave`, `JARVIS_BRAVE_SEARCH_KEY`, allowed hosts and subscriber consent. A new installation has no sample news.
- Follow the [Lapse operator and account steps](LAPSE_INTEGRATION.md). Use read-only access unless explicitly authorizing changes under V3. The integration uses Authorization Code, PKCE and separate in-app permission for a briefing. Never enter a Lapse account password in JARVIS.
- Choose any local hour and minute and an IANA timezone under **Settings → Daily briefing**. A daily record is unique per local date. The first valid minute after a DST gap is used, with the earlier occurrence in a repeated hour. Manual requests reuse pending work. No article or expiration data means no fabricated content.
- Push requires an Expo project, a native build with device credentials, `EXPO_PUBLIC_EAS_PROJECT_ID` if absent in build metadata, `JARVIS_PUSH_MODE=expo`, independent 64-hex `JARVIS_PUSH_KEY` and optional `JARVIS_EXPO_PUSH_ACCESS_TOKEN`. Account permission, OS permission and valid device registration are all required. A provider ticket is not proof of delivery to a device.

## Production upgrade

1. Review backup and restore readiness. Rehearse on an isolated database. Use the session pooler on 5432 and a migration-only `JARVIS_DATABASE_URL` in the operator shell. Follow [the Supabase runbook](PRODUCTION_V1.md) for role permissions and CA verification. From migration 12, apply 13 through 17 in sequence with Knex. No schema reset or recreation of existing roles is needed.
2. Run `pnpm --filter @jarvis/api db:status`, `pnpm --filter @jarvis/api db:migrate`, then status again. Migration `202612230017_consumer.cjs` adds provider options and timestamps, the encrypted-secret Lapse configuration, two usage purposes and JSON Feed support. It preserves prior records. With the previous grants already in place, apply the following as migrator.

```sql
grant update (lapse_config) on table jarvis.jarvis_system to jarvis_api;
```

3. Verify the API role has no owner, audit-history or migration write privilege. Use the restricted transaction pooler URL on 6543 in the API only. Provide `JARVIS_DATABASE_CA_BASE64` if necessary, existing `JARVIS_JWT_SECRET`, `JARVIS_CREDENTIAL_KEY`, `JARVIS_PLUGIN_KEY`, `JARVIS_CRON_SECRET`, and exact comma-separated web origins in `JARVIS_WEB_ORIGINS`. Use independent random 32-byte hex keys for new deployments. Preserve existing keys. Keep the two web apps and API same-site for secure refresh cookies.
4. Run `pnpm build:api` and deploy the repository's Nest host using the [production instructions](PRODUCTION_V1.md), or start a persistent host with `NODE_ENV=production pnpm --filter @jarvis/api start`. Build the Admin app with `JARVIS_ADMIN_API_ORIGIN` set to the API origin and `pnpm build:admin`. Publish `apps/admin/dist` on its own HTTPS site. Build Expo with only public runtime values.
5. Production and Vercel disable local timers. Enable Supabase Cron, pg_net, Vault and pgcrypto. Set Vault values `jarvis_api_origin` and `jarvis_cron_secret` matching the public API and API secret. Apply [ops/supabase/cron.sql](../ops/supabase/cron.sql) after API deployment. These six named minute checks trigger the existing signed workers for topic discovery, collection, ranking, briefing, delivery and cleanup. Confirm six unique active jobs, successful HTTP responses and recent automatic heartbeats under **Background Jobs**. Manual actions cannot demonstrate automatic delivery. Coverage checks target two hours and sources default to hourly. Queue delays, upstream limits and OS delivery can add latency.
6. For rollback, pause affected routes and jobs and redeploy the previous compatible application first. Keep migration 17 and encrypted configuration in place. Its down migration removes new settings and will refuse rollback with JSON feeds present.

## Repeatable verification

Run only with the local Compose database, no hosted database URL and an installed Chromium executable. The script creates and removes an isolated test schema. All account and provider data in these tests are synthetic. The provider transport, Lapse and article inputs are isolated. The test uses the actual Nest API and exported interfaces.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build:api
JARVIS_ADMIN_API_ORIGIN=http://127.0.0.1:3102 pnpm build:admin
EXPO_PUBLIC_API_URL=http://127.0.0.1:3102 pnpm --filter @jarvis/mobile exec expo export --platform all --max-workers 2 --output-dir /tmp/jarvis-consumer
CHROMIUM_PATH=/usr/bin/chromium JARVIS_TEST_WEB_DIST=/tmp/jarvis-consumer JARVIS_UI_SCREENSHOTS=/tmp/jarvis-shots pnpm test:interfaces
pnpm build:admin
```

The suite covers both themes at 320, 360, 375, 390 and 430 CSS pixels, plus Admin at 375 and 1360. Set `JARVIS_UI_WIDTH=390` for the two detailed mobile journeys. Pass `--unconfigured` for the disabled AI and Lapse user journey. Pass `--admin-only` for the console using unconfigured service defaults and an isolated provider contract. Browser tests cannot establish microphone behavior, real provider charges, push delivery or the state of a hosted database.
