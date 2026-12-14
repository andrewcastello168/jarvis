# JARVIS roadmap

Current V1 onboarding and channel behavior are defined in [V1 Personalization](PERSONALIZATION.md). The phase table records the earlier implementation milestones.

| Phase | Scope |
| --- | --- |
| 0 | pnpm workspace, Expo Router, NestJS, Knex, and a local PostgreSQL instance. |
| 1A | Premium mobile experience, including local personalization and clearly labeled previews. |
| 1B | Local PostgreSQL account schema, JWT access, rotating sessions, onboarding, profile, interests, goals, and preference APIs and mobile flows. |
| 2 | Provider-independent AI Engine, InferHub, streaming Assistant, and AI usage and budgets. |
| 3 | Persistent conversations, consented memory with provenance and review, personal projects, bounded context retrieval, and user-managed transcript retention. |
| 4A | Shared RSS and Atom ingestion, polling, source health, and unranked Latest articles. |
| 4B | Personalized Radar, consented batched relevance scoring, deterministic fallback, free-text watchlists, feedback, and Saved. |
| 4C | Shared topic resolution, multilingual aliases, private subscriptions, public source reuse and automatic RSS/Atom discovery with bounded search and operator review. |
| 5 | Local-time daily briefings, grounded insights, high-relevance Radar alerts, notification inbox, and opt-in Expo push with separate receipts. |
| 6A | Trusted plugin engine, mock Lapse, scoped policy, Assistant tool cards and confirmation. |
| 6B | Postponed while Lapse is undergoing independent development. |
| 7 | Foreground device recognition, normal Assistant text inference, and automatic, interruptible platform speech playback. |

Production database roles, multi-instance throttling, environment configuration, and native device verification remain deployment work. Later phases have their own implementation scope.

## V1 production

The [production runbook](PRODUCTION_V1.md) covers Vercel, pooled Supabase PostgreSQL, signed Cron dispatch, immediate topic discovery, local hourly ranking, the global briefing hour, and reference-safe retention. Hosted provider configuration, Cron activation, and native push verification remain deployment work.
