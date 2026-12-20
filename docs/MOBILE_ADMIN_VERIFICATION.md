# Mobile and management release review

## Scope

The existing three-step onboarding flow, topic subscriptions, recommendation cache, Radar, preferences, Voice Mode, Assistant, Lapse adapter and briefing engine remain in the Expo and NestJS workspace. The mobile navigation and design follow the final prototype, with a dedicated Assistant tab to retain direct chat and voice access. The separate Admin Web client uses the same API and authentication. The [management guide](ADMIN_CONSOLE.md) lists endpoints, role boundaries, setup and deployment details.

## Local checks

| Check | Result |
| --- | --- |
| Frozen installation | Passed with pnpm 11.25.0 and scripts disabled |
| Lint and TypeScript | Passed for the workspace |
| NestJS and Admin Web builds | Passed |
| Expo export | Passed for Android, iOS and web |
| Automated tests | 108 API and 2 mobile tests passed, no skipped tests |
| Browser flow on Expo Web | Chromium at 320, 390 and 430 px, dark and light, with an additional enlarged-text check in Settings |
| Browser flow on Admin Web | All eight sections at 1360 and 375 px |

The local browser suite uses isolated schemas on the Compose PostgreSQL instance. It registers an account, checks background suggestions, navigates recommendation batches, searches the catalog and keeps selections. It picks 07:13 in New York, verifies a preparing state, follows an additional topic with an available article, saves and removes a bookmark and generates a briefing with permitted Lapse expirations and Radar. It opens Assistant and Voice Mode, changes delivery to 08:45, reloads the session, changes theme and deletes the test account. The console walkthrough changes a role, stores a disabled provider with an isolated credential, changes a feature route, creates a canonical topic, runs a worker, checks history, edits the default local time and signs out.

PostgreSQL integration tests cover concurrent owner attempts, owner protection, privilege boundaries, session invalidation, closed registration, budget limits, encrypted vendor and personal keys, route precedence, source reuse, job leases, scheduling and deletion. A Kathmandu briefing becomes due at 01:28 UTC for a 07:13 local selection. A schedule change after generation does not create another automatic record on that local day.

## Deployment checks still required

- Inspect the target schema, take a backup and apply the pending migrations in order. A database ending at 12 requires 13 through 15. Apply the restricted runtime grants and provision the owner using the [production runbook](PRODUCTION_V1.md).
- Install the six minute-resolution Cron entries, check signed dispatches, observe real worker capacity and verify push receipts. The checks here cover scheduling logic locally. No hosted schedules were installed.
- Verify speech recognition, synthesis, OS notification permissions, secure storage and push on real devices. Expo exports verify bundling only.
- Verify approved live provider credentials, model capabilities and costs separately. The tests used local adapters and stubbed HTTP responses. Lapse account delegation and meetings are outside the available upstream contract.
