# JARVIS V3

## Audit and changes

The reference was main at f37f9f2 plus the feed activation changes through 1a96f28. The V3 branch includes that work so the same API can refresh sources and run the local workers. Data in existing installations stays in place.

| Area | Before | V3 implementation |
| --- | --- | --- |
| Mobile | Home existed as a hidden tab. Login and onboarding opened Radar. Briefing occupied a tab. | Home, Assistant, Radar and Settings. /briefing is a stack page with history. Article, notification, integration and briefing links retain their paths. |
| Context | Confirmed memories, projects, goals, professional profile, chat history, followed interests and limited public references already existed. Profile name lookup depended on keyword overlap. | Existing privacy gates, per-user retrieval, memory editing, history and bounded prompts remain. Name, timezone and briefing preference questions can match explicitly. Local Lapse turns stay out of provider history. |
| AI Engine | Managed and personal credentials, streaming, usage ledger, feature routing, bid limits, ordered fallback and model tests existed. | The same BrainService still owns generation. No model list, second provider client, billing change or paid call on Home. Tool selection can use the existing consent-gated plugin routing feature. |
| Lapse | Live OAuth requested read only. The development adapter had simulated changes. The existing action queue already protected confirmation and encrypted payloads. | The live adapter accepts optional delegated permissions, events and verified writes. The separate development adapter remains isolated. See [Lapse](LAPSE_INTEGRATION.md). |
| Radar | Catalog, polling, ranking, saved articles, attribution, de-duplication and immediate matching were available. Zero connected sources meant no articles. | Search the collected public catalog from Explore → Latest. Home includes at most one ranked update with the server explanation. Explicit monitors use strict subscription matching. |
| Proactive work | Per-user local days, quiet hours, daily and on-demand digests, delivery and receipts existed. There were no recurring user monitors. | The same proactive cycle now claims monitor work and the same notification queue handles delivery. The briefing shows authorized items, project or goal insights when enabled, scheduled checks, and available articles. Only public article snippets go into the briefing AI feature. |
| Settings | Some personal tools were reachable only via nested screens. Session revocation covered current or all devices. | Interests, projects, memory, goals, followed topics, voice, monitors, notification preferences and individual remote sessions are reachable directly. Account deletion and owner safeguards remain in place. |

Home reads existing user, preferences, goals, latest briefing, notification count, plugin catalog, monitor results and feed endpoints. It never asks a provider to generate a dashboard. Upcoming items are snapshots from an authorized briefing or today's monitor. Open the item to fetch its current state. Automatic monitoring is opt-in. If sources are unavailable, the rest of the screen can still load.

## Implementation map

1. The worker and feed activation changes in `apps/api/src/discovery`, `topics`, `admin/catalog.ts`, `main.ts` and `apps/admin/src` let an operator review sources and run the existing jobs. The approval step matters when a subscribed topic still has zero sources.
2. The delegated flow uses `apps/api/src/plugins` and `discovery/http.ts`. `live-items.ts` verifies writes. Mobile uses the existing activity view and the new `lapse-editor.tsx`. A pending creation resolves its category label only against recent authorized lookups for that connection.
3. `auth.ts`, `assistant/context.ts` and `discovery/controller.ts` provide session controls, context and article search. `proactive/automations.ts`, `internal/jobs.ts`, `internal/schedules.ts`, the proactive engine and delivery code share the worker lifecycle with `ops/supabase/cron.sql`.
4. `apps/mobile/app` holds the tab and stack routes. `apps/mobile/src/screens` contains the entry, home, assistant, briefing, discovery, plugin, automations and settings changes. User settings never expose AI Engine credentials.
5. `apps/api/test/intelligence.test.cjs` checks context, ownership, DST, monitors, delegated access and concurrent confirmation. Existing migration fixtures now reverse dependencies in order. `ops/tests/interfaces.cjs` and `ops/tests/lapse-contract.cjs` exercise browser journeys. No new runtime dependencies are required.

## API

All new application endpoints require a current bearer session. The API derives the owner from it. The existing callback uses a one-use state instead.

| Request | Behavior |
| --- | --- |
| GET /auth/sessions | Active family IDs, device labels, expirations and the current flag. No tokens. |
| DELETE /auth/sessions/:family | Idempotent for another family of the caller. The current family requires ordinary sign-out. |
| GET /discovery/articles?q=compiler | Literal substring search in public title, excerpt and topics with the existing source filter and pagination. The query may contain 1–100 characters. |
| GET /automations | Owned monitors, candidate subscriptions, availability, scheduler heartbeat, up to 30 recent runs and a bounded permitted upcoming snapshot. |
| POST /automations | Send {"kind":"topic","watchId":"<owned watch UUID>","time":"09:17","weekday":1} or {"kind":"lapse","time":"08:43"}. Omit weekday for daily checks. Sunday is 0. |
| PATCH /automations/:id | Send {"enabled":false} to pause or true to resume. Resuming recalculates the next local occurrence. |
| DELETE /automations/:id | Removes the selected monitor and its run history. Leaves Lapse records and topic subscriptions intact. |
| GET /briefings/latest and /briefings/:id | May include monitors with their scheduled instant, plus the existing consent-checked plugin activity. |
| POST /plugins/lapse/connect | Mode live with optional scopes array. Defaults to read. |
| POST /plugins/lapse/actions and /plugin-actions/:id/decision | Same request IDs, confirmed execution and audit path. Additional event, category and delete tools are documented in [Lapse](LAPSE_INTEGRATION.md). |

## Scheduling and storage

Migration 202612250019_intelligence.cjs creates jarvis_automations and jarvis_automation_runs. It adds a due index, unique per-user source constraints, a per-monitor local-day key and a timezone invalidation trigger. The updated push invalidation function distinguishes monitor consent from ordinary insights. Existing accounts start with zero monitors. An empty-table rollback is supported for isolated tests. Use a forward fix if any monitors exist.

During a rolling update, `GET /automations` returns `available: false` with a reason of `migration` or `permissions` if the monitor tables are missing or the current role lacks the required grants. Writes then fail with HTTP 503 and `MONITORS_UNAVAILABLE`. Briefings and other jobs skip the unavailable monitor data. The API checks again on the next request. Home identifies failed network requests and retries only those sections.

Run `pnpm db:check` with the API connection to inspect table availability without modifying data. This check reports access for the current role. When migration 19 or its grants are missing, follow [the migration runbook](PRODUCTION_V1.md#3-rehearse-then-apply-migrations) with the migration role. A successful storage check does not verify the scheduler or a Lapse connection.

A due check claims a one-minute lease using SKIP LOCKED, releases its transaction before reading the source and revalidates ownership, privacy and the lease before publication. A transient read failure is eligible for up to three checks with five-minute spacing in the same day. A restart can reclaim an expired lease. New topic articles must match the subscription, fall in the monitoring window and survive negative feedback and prior-alert checks. A Lapse monitor checks today and tomorrow. No personal reminder text enters a push. A matching check may still be muted by the alert preference or daily limit. Delivery rechecks eligibility and quiet hours. Run status “Added to inbox” records insertion, not device receipt. Run retention is 90 days. Encrypted Lapse execution snapshots expire independently after 30 days and are cleared on disconnect.

## Local validation

Use a disposable checkout with the pinned Node and pnpm versions and a local Compose environment. Check both .env and apps/api/.env before starting. A hosted JARVIS_DATABASE_URL would select a real installation. Keep all existing secrets unchanged. See the [root setup](../README.md) for generating a development JWT secret.

~~~sh
pnpm install --frozen-lockfile
pnpm db:up
pnpm db:check
pnpm --filter @jarvis/api db:status
pnpm --filter @jarvis/api db:migrate
pnpm dev:news
~~~

Start `pnpm dev:admin` and `pnpm --filter @jarvis/mobile web` in two other terminals. Use the API at 127.0.0.1:3100, Admin at 127.0.0.1:8092 and the Expo Web URL shown in the terminal. dev:news already starts the API. Never run a second copy on 3100. A local scheduler needs the API process to stay running. No Vercel deployment is needed for local Radar or local briefing checks.

1. Register a separate development account. Set the occupation, select topics, pick an IANA timezone and a minute such as 07:13. Open Home. Verify the greeting, Assistant shortcut and briefing history. Verify restart keeps profile, theme and selections.
2. Use [Admin setup](ADMIN_CONSOLE.md) and [feed activation](DISCOVERY_ENGINE.md#get-news-into-radar-from-admin). Approve legitimate publishers, check sync results and open Radar. Search Latest, save a story, unfollow and reopen Saved.
3. Use a verified route in [AI Engine](AI_ENGINE.md). Check the actual provider response and request log before relying on it. Test a relevant memory in a fresh chat, edit it, disable recall and verify isolation with another account.
4. With the registered test client, follow [Lapse setup](LAPSE_INTEGRATION.md). Verify the read-only default. On a separate grant allow only the writes needed. Try “Remind me to renew my driving license next month.” Supply the exact date and category. Cancel once, then submit a separate test action and compare the confirmed record in Lapse. Check readback after edits and test disconnect.
5. In Notifications enable the appropriate alert and a positive daily limit. Under Automations create a check for a few minutes ahead. Verify Recent checks, the in-app inbox when eligible, pause, resume and delete. Compare the stored briefing after local delivery time with history. Device push and speech require supported native devices and permissions.
6. Sign in elsewhere, revoke that session in Settings and verify it cannot refresh or use an old access token.

~~~sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build:api
JARVIS_ADMIN_API_ORIGIN=http://127.0.0.1:3102 pnpm build:admin
EXPO_PUBLIC_API_URL=http://127.0.0.1:3102 pnpm --filter @jarvis/mobile exec expo export --platform web
CHROMIUM_PATH=/usr/bin/chromium pnpm test:interfaces
CHROMIUM_PATH=/usr/bin/chromium pnpm test:interfaces --lapse-contract
~~~

Browser tests use isolated database schemas and test transports. The Lapse contract suite exercises the real application callback, permission checks, Assistant, review and receipt verification with a local issuer substitute. These tests cannot establish external availability, pricing or delivery.

### Focused browser regression

With the local Compose test environment, an API build, Chromium and the web export configured as above, run `pnpm test:interfaces --personal-context`. For Expo development exports, set `EXPO_NO_BUNDLE_SPLITTING=1` and use `--dev` to include React Native Web text node diagnostics. The journey checks Home recovery after a failed automations request, both Indonesian prompts, chat context labels and manual memory creation with an active filter. It uses the isolated test provider.

## Release requirements and limits

Follow [the production runbook](PRODUCTION_V1.md). Rehearse and verify backups first, apply migration 19 with the migration role, repeat grants, update the existing Supabase Cron SQL and release matching API, workers and clients. The existing proactive job must be enabled and invoked each minute for minute-level scheduling. Check heartbeat and backlog. Provider delay, downtime and OS delivery policy can affect actual arrival. Use one scheduling deployment. Configure HTTPS, Vault and Cron before relying on unattended hosted jobs. Deploy with stable credential keys. Keep development mocks off. Production push requires Expo configuration and real tokens.

Assistant uses bounded tool intents and structured editing. It handles supported English and Indonesian requests, asks for missing information through forms and requires a human confirmation. It does not autonomously operate arbitrary services. Lapse owns recurrence calculations. Change complex recurrences and durations in Lapse. Monitors cover followed topics and upcoming Lapse records, with daily or weekly cadence. Only the most recent checks are shown. The public article search uses a bounded result page and a literal scan. Reassess indexing if the retention window grows.
