# Proactive Engine

V1 briefings filter eligible Radar articles by canonical channel and include eligible collected stories while ranking is pending. The selection, local scheduling, and delivery path are described in [V1 Personalization](PERSONALIZATION.md).

The worker reads existing, qualified Radar recommendations, profile timezone, watchlists, preferences, goals and project data. It reuses the Context Engine's local Radar projection for interests and eligible confirmed memory. It performs no RSS polling, topic expansion or Radar rescoring.

## Daily generation

- Daily briefings are disabled until a user enables them. The default local time is 07:00. A saved notification time overrides the installation default. The profile IANA timezone controls scheduling. Manual time zones survive device changes. A spring-forward gap runs at the first valid minute after the gap. The first occurrence of a repeated time governs fall-back. Uniqueness on owner, local date and kind also protects repeated runs and timezone changes.
- Durable PostgreSQL state holds the next eligible times, an input revision, a 90-second lease and a request ID. Workers claim with `FOR UPDATE SKIP LOCKED`. Before applying output, the worker checks the revision, consent and active account again. A stale generation can recover locally without replaying inference.
- The schedule processes the current local day. A missed day does not generate old notifications. Manual refresh enqueues work, uses a separate request when regenerating, and permits one regeneration per local day with a six-hour cooldown. The initial manual request can fill an ungenerated day before its scheduled time. A regeneration creates no additional daily notification.
- Selection takes at most four qualifying articles from the last three days. Channel accounts use exact subscription matches. Matching URLs, repeated IDs and substantially overlapping headlines are collapsed before selection. It excludes exploration, dismissed articles and downvotes. Exact watchlist and eligible local context matches inform ordering. Article links resolve against the shared public collection at read time. A quiet briefing is persisted even when the account suppresses its notification.
- A personal insight may reference a goal with a recorded target date in the next three days, an exact article match to an active project, or multiple recent matches to a high-priority watchlist topic. References are checked again when rendered. The server never infers a deadline. The app can suggest a next step without changing external or personal data.

## AI and cost

AI briefing consent is separate from Radar AI consent and requires personalization. The `daily_briefing` route accepts only approved structured-output models. The request contains numbered public article candidates, short public excerpts and coarse match categories. It never contains names from the account, goal or project titles, memories, transcripts, or account identifiers. Generated output can only order supplied items and select supplied extractive excerpts. Fabricated references, claims or fields fail validation.

The durable `ai_started_at` checkpoint allows at most one ordinary provider reservation attempt per account per local date. A manual regeneration has its own request ID and uses the same AI ledger, application and user budgets, token accounting, allowlist, cancellation and interactive priority as Assistant. An invalid, disabled, cancelled or over-budget request falls back to deterministic local selection. A provider failure may still be accounted by the ledger. The mock route records simulated usage and dispatches no external request.

## Radar alerts and insights

The worker reads completed Radar scores as ranking signals. The default threshold is 90. Candidates need a watchlist match of at least priority three, or a score of at least 95. They must be at most 24 hours old and still eligible on delivery. The default cap is two daily alerts and insights combined, and Radar alerts have a two-hour cooldown. The account can choose zero to four alerts per day. Personal insights have a seven-day cooldown. Quiet hours suppress alert creation, including overnight periods. Equal start and end disables quiet hours. An alert can group up to three fresh high-priority matches that share a public article topic. Its leading and grouped articles are excluded from later alerts for the same account while the event is retained.

## API

| Operation | Endpoint |
| --- | --- |
| Today's state and content | `GET /briefings/latest` |
| History and owned detail | `GET /briefings`, `GET /briefings/:id` |
| Enqueue a refresh | `POST /briefings/refresh` |
| Most recent eligible insight | `GET /notifications/insight` |
| Schedule and consent | `GET /preferences`, `PATCH /preferences` |

All operations are authenticated. Viewing Home or history causes no generation. Private references are checked server-side. Personalization opt-out hides personal briefing content, prevents AI dispatch and cancels queued personal delivery.

## Local operation

Run the Phase 5 migration on local PostgreSQL. Use `pnpm --filter @jarvis/api proactive briefings` and `pnpm --filter @jarvis/api proactive alerts` for separate bounded passes. Set `JARVIS_PROACTIVE_SCHEDULER=true` for an opt-in local loop. `JARVIS_PROACTIVE_TICK_MS` defaults to 30000 and `JARVIS_PROACTIVE_BATCH` to five. The Radar alert threshold is set with `JARVIS_PROACTIVE_ALERT_THRESHOLD`. Hosted [Supabase Cron](PRODUCTION_V1.md) calls the authenticated, bounded proactive route. The local interval is disabled on Vercel. [Database](DATABASE.md#phase-5-proactive-intelligence) · [Notification Engine](NOTIFICATION_ENGINE.md)

## Verification

The local scenario ranks an article through the existing Radar worker, generates and persists a consented mock briefing, creates a separate unread event, submits it to mock delivery and fetches a simulated receipt. It verifies the owned briefing and article through the notification route, then repeats the worker pass to check that the same briefing, event, delivery and AI request are not duplicated.

Chromium exercised schedule changes, the empty and populated notification center, read tracking, simulated push-link routing, briefing history and article details at 320, 390 and 430 px. The screenshots use local sources and a disposable account. [Dark](screenshots/phase-5-dark.jpg) · [Light](screenshots/phase-5-light.jpg)

## Production V1

V1 uses a single database-backed local briefing hour. Mobile synchronizes the IANA timezone and failed work can retry the same daily row within its local day. [Production operation](PRODUCTION_V1.md)
