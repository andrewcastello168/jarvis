# JARVIS V1 personalization delivery

This change is based on GitHub `main` at `8dd35bb`.

## Repository audit and implementation

| Area | Finding and implementation |
| --- | --- |
| Profile and onboarding | The earlier mobile flow saved interests, goals, and watchlists independently over four steps. The current flow saves the profile with optional industry, confirms one set of channel subscriptions, and shows actual readiness on the third step. |
| Shared knowledge | The Topic Engine already had canonical topics, aliases, source mappings, persistent coverage jobs, and per-account subscriptions. V1 exposes that relationship through `/channels` and keeps public data shared. |
| Database | Migration `202612120013_personalization.cjs` adds the recommendation cache, small profile and catalog fields, search indexes, and 30 master topics. It reuses existing topic IDs and migrates recognized public selections without granting new discovery consent. Existing private data remains stored. |
| Recommendations | Indexed database relevance is evaluated before supplementing. Eligible equivalents use a versioned, expiring cache and a leased fill. Both purposes use the existing AI Engine, with no provider calls from mobile. |
| Validation | Exact names, aliases, bounded nearby matches, and structured validation produce a single user-facing interest selection. Only explicit follow can publish a validated candidate. Owner-bound signed selections, quotas, privacy checks, and global topic locking protect that write. |
| Discovery and delivery | Existing RSS/Atom, Brave, topic leases, Radar, Proactive, and Notifications are reused. A channel with coverage reuses it. Pending demand drives a shared job, and loss of consent fences the work. Daily briefing uses followed-channel articles and the existing scheduler. |
| Mobile navigation | Home, Assistant, Radar, and You replace the five-tab layout. Radar Following and You → My Interests share the same routes and controls. Connected Apps is under You. Saved, feedback, Assistant, Memory, goals, and optional Lapse remain available in their existing roles. |

[Personalization business flow and API contract](PERSONALIZATION.md) · [Production rollout](PRODUCTION_V1.md)

## Automated verification

- `pnpm typecheck` passed for both packages.
- `pnpm lint` passed.
- `pnpm test` passed all 93 tests using local PostgreSQL 17. This also built the NestJS API.
- The personalization integration suite applied migration 13 to a schema already on migration 12. It verified seeded identity reuse, private legacy data preservation, idempotent migration runs, role-based recommendations, cache reuse and expiry, invalid output, private input, alias and topic distinction, shared jobs and articles, concurrent follows, fenced recovery, back-navigation reconciliation, authorization, no-interest onboarding, first briefing, and operation with Lapse disabled.
- Expo exported Android, iOS, and web bundles. An additional web export used the local review API.
- Chromium passed the onboarding and channel-management flow at 320 px and 430 px in both light and dark themes. Checks covered profile entry, topic search and validation, preserved selections when going back, truthful empty readiness, four-tab navigation, and shared unfollow state.
- `git diff --check` passed.

## Operator handoff

Production rollout requires the usual schema backup and approval before migration 13, then updated grants, a matching API deployment, and the EAS device build. Start coverage with approved RSS/Atom sources and check actual channel readiness. The first live test should use a signed worker request and provider budgets approved for the deployment.

Validation of a new arbitrary label remains conservative when it cannot establish a public subject without risking private data. Such labels stay unresolved until clarified. The first-beta article summary is the shared source excerpt. Device sign-in, native microphone and push, live InferHub or Brave credentials, production feed readiness, and Supabase migration 13 still need deployment verification.

## Modified files

```text
.env.example
AGENTS.md
README.md
apps/api/migrations/202612120013_personalization.cjs
apps/api/src/ai/config.ts
apps/api/src/ai/providers.ts
apps/api/src/app.module.ts
apps/api/src/assistant/context.ts
apps/api/src/config.ts
apps/api/src/personal.ts
apps/api/src/personalization/controller.ts
apps/api/src/personalization/recommendations.ts
apps/api/src/personalization/subscriptions.ts
apps/api/src/personalization/validation.ts
apps/api/src/proactive/candidates.ts
apps/api/src/proactive/engine.ts
apps/api/src/proactive/types.ts
apps/api/src/radar/candidates.ts
apps/api/src/radar/ranking.ts
apps/api/src/schemas.ts
apps/api/src/topics/catalog.ts
apps/api/src/topics/jobs.ts
apps/api/src/topics/signals.ts
apps/api/src/topics/types.ts
apps/api/src/topics/worker.ts
apps/api/test/personalization.test.cjs
apps/api/test/phase-4c.test.cjs
apps/mobile/app/(tabs)/_layout.tsx
apps/mobile/app/(tabs)/plugins.tsx
apps/mobile/app/_layout.tsx
apps/mobile/app/channel/[id].tsx
apps/mobile/app/interests.tsx
apps/mobile/app/plugins.tsx
apps/mobile/src/account.ts
apps/mobile/src/personalization.ts
apps/mobile/src/screens/assistant.tsx
apps/mobile/src/screens/channels.tsx
apps/mobile/src/screens/discovery.tsx
apps/mobile/src/screens/entry.tsx
apps/mobile/src/screens/home.tsx
apps/mobile/src/screens/personal.tsx
apps/mobile/src/screens/plugins.tsx
apps/mobile/src/screens/profile.tsx
apps/mobile/src/screens/radar-personal.tsx
apps/mobile/src/screens/radar.tsx
apps/mobile/src/screens/settings.tsx
apps/mobile/src/screens/topic-discovery.tsx
apps/mobile/src/state.tsx
apps/mobile/src/ui.tsx
docs/AI_ENGINE.md
docs/ARCHITECTURE.md
docs/DATABASE.md
docs/DISCOVERY_ENGINE.md
docs/PERSONALIZATION.md
docs/PERSONALIZATION_VERIFICATION.md
docs/PROACTIVE_ENGINE.md
docs/PRODUCTION_V1.md
docs/RADAR_ENGINE.md
docs/REQUIREMENTS.md
docs/ROADMAP.md
docs/SOURCE_DISCOVERY.md
docs/TOPIC_ENGINE.md
```
