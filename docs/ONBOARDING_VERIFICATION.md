# JARVIS onboarding and delivery review

The review started from main at `da33926`. This change extends the existing Expo Router screens, NestJS controllers, Knex transactions, provider routing, accounting and signed worker endpoints. The authentication flow, Assistant, Lapse integration, retention and public feed ingestion remain in place.

## What changed

| Area | Starting behavior | Updated behavior |
| --- | --- | --- |
| Background | A profile save preceded recommendations. | The app collects status and detail in memory. PostgreSQL resolves public labels, abbreviations and typos. Free text is accepted. |
| Suggestions | A single recommendation list, with AI supplementation for a thin result. | Hybrid ranked batches, independent selected chips, previous-page cache, full-catalog lookup and validated custom topics. Explicit AI consent is saved before any provider request. |
| Completion | A server-side selection draft and channel readiness screen, followed by Home. | One atomic completion request saves the background, schedule and subscriptions. Radar opens immediately. Older clients keep their existing routes. |
| Radar | For You depended on saved ranking rows. | The empty ranked feed can read recent matching articles immediately. A preparing channel refreshes while visible. Sources and jobs stay shared. |
| Scheduling | Hourly hosted dispatch and an installation-wide briefing time. | Demand checks prioritize new work, incomplete coverage is eligible every two hours, and each account can set its local time and device or fixed zone. |
| Briefing | Ranked evidence, history, local-day keys, notification outbox and optional AI. | Selection also uses unranked subscription matches, filters repeated stories and exposes original source links. Push remains independent. |

## Rendered screens

The captures use local fixture accounts and mock providers. Select an image to view it at phone resolution.

| Background | Topics | Briefing |
| --- | --- | --- |
| ![Occupation and job title](screenshots/onboarding-background-390-dark.png) | ![Selected topic and Explore more](screenshots/onboarding-topics-390-light.png) | ![Daily time and fixed zone](screenshots/onboarding-briefing-390-dark.png) |

| Radar at 320 px | Settings at 320 px |
| --- | --- |
| ![Preparing new topics](screenshots/onboarding-radar-320-light.png) | ![Notification schedule](screenshots/onboarding-settings-320-dark.png) |

## Verification

The API suite uses isolated schemas in the local JARVIS PostgreSQL 17 Compose service. The upgrade test starts at migration 12, inserts an existing user's data, applies 13 and 14, and checks the preserved records. The SQL gate test executes the queue predicates locally without installing Cron or making an HTTP dispatch.

| Check | Result |
| --- | --- |
| `pnpm lint` and `pnpm typecheck` | Passed for the configured workspaces. |
| `pnpm test` | NestJS build, 99 API tests and 2 mobile state tests passed. |
| Expo export with `--platform all` | Web output and Android and iOS Hermes bundles generated. |
| Chromium with the local API | Passed the sign-up to Radar and Settings flow in light and dark themes at widths of 320, 390 and 430 px. The 320 px light run also passed with reduced motion and enlarged browser text. |

The browser walkthrough changed the background status, selected a suggestion, changed recommendation pages, went back without another request, searched by alias, added a custom topic, removed a selection and checked the draft after going back a step. It completed onboarding, checked the preparing state, opened Following, followed another topic in Explore and verified that a manually selected zone and edited delivery time survived a reload.

The integration tests cover consent and budgets, stale device writes, invalid and ambiguous input, owner-bound signed offers, transaction rollback, repeated completion, competing follows, stale leases, checkpoints, immediate articles, new content, DST changes, concurrent daily generation, quiet days and push suppression.

## Release notes

1. Follow the [production runbook](PRODUCTION_V1.md) for schema backup, pending Knex migrations and role grants. Migration 14 adds the reviewed background dictionary and two profile columns. Deploy the API before the new app. The prior client remains supported.
2. Check [routes, limits and payloads](PERSONALIZATION.md). Defaults are ten suggestions, five daily AI recommendation requests per account, thirty followed topics and one automatic briefing per local day. Previous selections are preserved. Keep custom topic validation and discovery consent enabled only as intended.
3. Register approved sources and apply [the six named schedules](../ops/supabase/cron.sql) through the authorized operator. Verify signed job outcomes, backlog and push receipts. Configure provider routes and credentials explicitly for live AI, web search and Expo push.

No production migrations, live providers, hosted schedules, signed native binaries or physical-device push were exercised. Test native permissions, keyboard behavior, accessibility services and real notifications before promotion. Cron checks establish eligibility. Actual delivery depends on worker capacity and provider latency. With a thin catalog or unavailable providers the final batch may be shorter. A user can still search and subscribe. Unfinished choices are held for the current onboarding session. A title-overlap heuristic can miss paraphrases or group closely related stories.
