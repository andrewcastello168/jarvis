# JARVIS roadmap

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
| 6 | External integrations and consented permissions. |
| 7 | Real-time Voice Assistant with consented microphone access. |

Production database roles, multi-instance throttling, environment configuration, and native device verification remain deployment work. Later phases have their own implementation scope.
