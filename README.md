# JARVIS

Start with [JARVIS V3](docs/PERSONAL_INTELLIGENCE.md) for Home, Assistant, Radar, automations, migration 19, local verification and deployment. The [V2 guide](docs/CONSUMER_V2.md) covers the earlier provider setup and migration 17.

JARVIS is a pnpm workspace with a NestJS API, an Expo Router mobile app and a responsive TypeScript admin console. The two clients share the existing authentication, PostgreSQL database and AI ledger.

See [Admin Console](docs/ADMIN_CONSOLE.md) for secure owner setup, API permissions, model routing, browser checks and deployment. For local development, start the API and use `pnpm dev:admin` on `http://127.0.0.1:8092`. The console requires a provisioned owner or administrator.

## Development tools

- Node.js 24.22.3 and pnpm 11.25.0. The versions are pinned in `.nvmrc` and `package.json`.
- Docker with the Compose plugin runs a dedicated PostgreSQL 17 instance for local development.

Lapse's manifests contain no exact Node.js or pnpm pin. Its Expo 58 and React Native 0.88 dependencies support Node.js 24 from 24.3.0 onward. Both Lapse lockfiles use format 9 and passed pnpm 11.25.0 frozen-lockfile checks. JARVIS has its own dependency lockfile.

## Run locally

From the repository root, enable or install the pinned pnpm version if needed. `pnpm install` provisions Node.js 24.22.3 for workspace scripts.

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
if [ ! -f .env ]; then cp .env.example .env; fi
pnpm db:up
pnpm db:check
pnpm --filter @jarvis/api db:migrate
```

Set `JARVIS_JWT_SECRET` in the root `.env` to a fresh 64-character hexadecimal key before starting the API. This command fills the empty example line locally without printing the key.

```sh
node -e 'const fs=require("node:fs"); const crypto=require("node:crypto"); const file=".env"; const text=fs.readFileSync(file,"utf8"); if (/^JARVIS_JWT_SECRET=.+$/m.test(text)) process.exit(0); const line="JARVIS_JWT_SECRET="+crypto.randomBytes(32).toString("hex"); fs.writeFileSync(file,/^JARVIS_JWT_SECRET=$/m.test(text)?text.replace(/^JARVIS_JWT_SECRET=$/m,line):text.trimEnd()+"\n"+line+"\n");'
```

Open a terminal for each app.

```sh
pnpm dev:api
pnpm dev:mobile
```

Check the running API from a separate terminal with `curl -fsS http://127.0.0.1:3100/health`.

Expo starts on port 8088. Use `pnpm --filter @jarvis/mobile web` for a browser session. Use the `android` or `ios` script on a workstation with the corresponding emulator or simulator available. Set `EXPO_OFFLINE=1` when starting Expo in an environment without access to Expo services.

To run the API against Supabase, put the restricted `JARVIS_DATABASE_URL` and `JARVIS_DATABASE_CA_BASE64` in the ignored `apps/api/.env` file. API startup loads that file before the root `.env`. Database commands and tests use the root `.env` and their shell environment.

## Managed cloud shell

If the shell cannot write to your home directory, set these variables before running the workspace commands in `/workspace/jarvis`.

```sh
export XDG_CACHE_HOME=/workspace/work/pnpm-cache
export XDG_DATA_HOME=/workspace/work/pnpm-data
export XDG_STATE_HOME=/workspace/work/pnpm-state
export __UNSAFE_EXPO_HOME_DIRECTORY=/workspace/work/expo-home
export EXPO_OFFLINE=1
```

## Check and manage the local database

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build:api
pnpm --filter @jarvis/api db:status
pnpm --filter @jarvis/api db:migrate
pnpm db:stop
```

Knex targets `jarvis_dev` on `127.0.0.1:55432`. Compose and Knex read `JARVIS_DB_PASSWORD` from the root `.env` or the shell environment. For an existing Compose volume, use the password set when that volume was initialized.

Store migration files in `apps/api/migrations`. `pnpm db:stop` retains the database in the Docker-managed `jarvis-dev_postgres-data` volume.

## Phase 1B mobile access

Start the API and run `pnpm --filter @jarvis/mobile web`. Open Expo’s URL and create a local account. Complete onboarding to open [Home, Assistant, Radar and Settings](docs/PERSONAL_INTELLIGENCE.md). Home opens the daily briefing and history. Settings includes personalization, memory, monitors, integrations and account security. Phase 1A browser screenshots remain in `docs/screenshots/`.

| Setting | Development value |
| --- | --- |
| `JARVIS_DB_PASSWORD` | The password for the local Compose database. |
| `JARVIS_JWT_SECRET` | Independent 32-byte hex signing key, required. |
| `JARVIS_ACCESS_TTL_SECONDS` | Defaults to 900. |
| `JARVIS_REFRESH_TTL_SECONDS` | Defaults to 2592000. |
| `JARVIS_API_HOST` and `JARVIS_API_PORT` | Default to loopback and port 3100. |
| `JARVIS_WEB_ORIGINS` | Comma-separated exact origins. Defaults to `http://localhost:8088` and `http://127.0.0.1:8088`. |
| `EXPO_PUBLIC_API_URL` | Optional mobile API URL in `apps/mobile/.env`. The app uses the matching loopback hostname for web, `10.0.2.2:3100` for Android Emulator and `localhost:3100` for iOS Simulator by default. |

Browser cookies require matching loopback hostnames or same-site HTTPS service domains. For a physical device on a trusted development LAN, explicitly bind `JARVIS_API_HOST=0.0.0.0` and set `EXPO_PUBLIC_API_URL` to the reachable development API address. PostgreSQL stays on loopback. The API, mobile app, and production deployments use separate configuration.

`pnpm test` uses isolated schemas in the local Compose database. Historical feature migrations include rollback checks. V1 migrations are forward-only. Use a disposable database to rehearse recovery and follow the [V1 deployment runbook](docs/PRODUCTION_V1.md) for release rollback.

See [Requirements](docs/REQUIREMENTS.md), [Architecture and routes](docs/ARCHITECTURE.md), [Database](docs/DATABASE.md), [Lapse reference](docs/LAPSE_REFERENCE.md), [Design system](docs/DESIGN_SYSTEM.md), and [Roadmap](docs/ROADMAP.md).

## Phase 2 Assistant

Apply migrations and configure a verified provider under Admin → AI Engine. Usage and request metadata are available there. Default development and production installs have no provider. The test adapters in older phase notes require an explicitly isolated test or development process.

For live InferHub, configure the server-only key, the approved model list, price ceilings, and the Assistant purpose route. See [AI Engine](docs/AI_ENGINE.md) for the configuration fields, endpoints, budget behavior, and privacy boundary. Run `pnpm test` against local PostgreSQL to verify the engine without paid calls.


## Phase 3 Assistant and Personal

Apply the new migration with `pnpm --filter @jarvis/api db:migrate`. The mock routes support chat and memory with `JARVIS_AI_MODE=mock`. If using explicitly configured model routes, add a `memory_extraction` route to an approved model with structured output enabled. `JARVIS_CONTEXT_TOKENS` defaults to 2400.

Assistant saves chats to your account. Open its history to search, rename, archive, or delete them. Settings → Memory, projects & timeline opens the personal workspace. Settings → Privacy and security controls context, extraction consent, optional automatic confirmation, and conversation retention. Existing device-only memory and project previews stay on the original device. Phase 3 screens read account data and do not import preview entries. See [Memory Engine](docs/MEMORY_ENGINE.md) and [Context Engine](docs/CONTEXT_ENGINE.md).

## Phase 4A public discovery

For a configured database, start `pnpm dev:news` in place of `pnpm dev:api`, start `pnpm dev:admin` separately, then open **Topics & Sources → Set up feeds**. [Start local workers, approve feeds and check briefings](docs/DISCOVERY_ENGINE.md#get-news-into-radar-from-admin). The workers act on the configured database and can run paid operations if enabled.

For CLI setup, run `pnpm --filter @jarvis/api db:migrate` and register an operator-reviewed source file with `pnpm --filter @jarvis/api discovery register "$(pwd)/docs/discovery-sources.example.json"`. Run `pnpm --filter @jarvis/api discovery poll` for a bounded cycle, or set `JARVIS_DISCOVERY_SCHEDULER=true` in the root `.env` for local scheduled collection. Radar shows Latest and Sources to signed-in readers. [Discovery setup and commands](docs/DISCOVERY_ENGINE.md)

## Phase 4B personalized Radar

Run `pnpm --filter @jarvis/api db:migrate`, collect articles, and follow topics or add interests. Use **Refresh recommendations** to queue a run. Run one due account with `pnpm --filter @jarvis/api radar rank`, or enable `JARVIS_RADAR_SCHEDULER=true` locally. Set `JARVIS_AI_MODE=mock` and opt in under Privacy to test structured scoring without external requests. [Radar setup and API](docs/RADAR_ENGINE.md)

## Phase 4C topic discovery

Follow topics in Radar → Explore or You → My Interests. Both screens manage the same channels. With consent, the existing Topic Engine prepares missing public coverage. See [V1 Personalization](docs/PERSONALIZATION.md) for API contracts and limits, and the [onboarding review](docs/ONBOARDING_VERIFICATION.md) for the three screens, verification results and deployment checklist.

## Phase 5 briefings and notifications

Apply local migrations and enable the daily briefing in notification settings. Run `pnpm --filter @jarvis/api proactive briefings` and `pnpm --filter @jarvis/api proactive alerts` for bounded passes or opt into the local scheduler. The inbox works on Expo Web without native push. Local delivery verification uses `JARVIS_PUSH_MODE=mock` and an independent encryption key. [Proactive Engine](docs/PROACTIVE_ENGINE.md) · [Notification setup](docs/NOTIFICATION_ENGINE.md)

## Phase 6A plugins

Register the confidential JARVIS client with the Lapse operator, configure Admin → Integrations and authorize under Settings → Lapse. The default grant is read-only. Users may authorize individual write permissions. See the [Lapse integration contract](docs/LAPSE_INTEGRATION.md) and [local test instructions](docs/CONSUMER_V2.md).

## Voice Mode

Open Voice Mode from Assistant, Radar or the dashboard. Device recognition sends the final message as text through the existing Assistant API, and device speech synthesis can play the reply automatically. Native recognition requires a development build. Browsers without recognition can use typing or keyboard dictation. [Voice Mode setup and verification](docs/VOICE_ENGINE.md)

## Production V1

See the [Vercel, Supabase Cron, and retention runbook](docs/PRODUCTION_V1.md) for the deployment configuration, SQL setup, and operator diagnostics.
