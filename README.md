# JARVIS

JARVIS is an independent pnpm workspace with a NestJS API and an Expo Router mobile app. Both use TypeScript.

## Development tools

- Node.js 24.22.3 and pnpm 11.25.0. The versions are pinned in `.nvmrc` and `package.json`.
- Docker with the Compose plugin runs a dedicated PostgreSQL 17 instance for local development.

Lapse's manifests contain no exact Node.js or pnpm pin. Its Expo 58 and React Native 0.88 dependencies support Node.js 24 from 24.3.0 onward. Both Lapse lockfiles use format 9 and passed pnpm 11.25.0 frozen-lockfile checks. JARVIS has its own dependency lockfile.

## Run locally

From the repository root, use the pinned Node.js version and enable or install the pinned pnpm version if needed.

```sh
nvm use
corepack enable pnpm
pnpm install --frozen-lockfile
if [ ! -f .env ]; then cp .env.example .env; fi
pnpm db:up
pnpm db:check
```

Open a terminal for each app.

```sh
pnpm dev:api
pnpm dev:mobile
```

Check the running API from a separate terminal with `curl -fsS http://127.0.0.1:3100/health`.

Expo starts on port 8088. Use `pnpm --filter @jarvis/mobile web` for a browser session. Use the `android` or `ios` script on a workstation with the corresponding emulator or simulator available. Set `EXPO_OFFLINE=1` when starting Expo in an environment without access to Expo services.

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
pnpm typecheck
pnpm build:api
pnpm --filter @jarvis/api db:status
pnpm --filter @jarvis/api db:migrate
pnpm db:stop
```

Knex targets `jarvis_dev` on `127.0.0.1:55432`. Compose and Knex read `JARVIS_DB_PASSWORD` from the root `.env` or the shell environment. For an existing Compose volume, use the password set when that volume was initialized.

Store migration files in `apps/api/migrations`. `pnpm db:stop` retains the database in the Docker-managed `jarvis-dev_postgres-data` volume.

## Phase 1A mobile preview

Run `pnpm --filter @jarvis/mobile web` and open the URL Expo prints. The welcome screen offers a demo entry. From Home, open Settings → Appearance to try light or system mode. Voice Mode contains an explicit scripted demonstration and an interruption scenario.

Phase 1A runs without the API or a database. Profile, appearance, and reading choices stay on the device. Assistant messages stay in the current session. Source articles, provider options, and integrations are previews.

See [Requirements](docs/REQUIREMENTS.md), [Architecture](docs/ARCHITECTURE.md), [Design system](docs/DESIGN_SYSTEM.md), and [Roadmap](docs/ROADMAP.md).
