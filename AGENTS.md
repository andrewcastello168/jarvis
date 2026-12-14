# JARVIS contributor instructions

For mobile UI tasks, read and apply [JARVIS mobile design](.agents/skills/jarvis-mobile-design/SKILL.md) and [Design system](docs/DESIGN_SYSTEM.md) before editing. Review rendered screens in both themes and follow the skill’s accessibility checklist.

Use the existing pnpm workspace and keep API and mobile changes in their owning package. Run `pnpm typecheck` and the applicable package checks before submitting changes. Treat Lapse as a read-only technical reference. Use JARVIS’s local PostgreSQL instance for development database work.

For authentication or database changes, read [Database](docs/DATABASE.md) and [Architecture](docs/ARCHITECTURE.md). Derive ownership from the authenticated session and keep migration, API, and test work on the local JARVIS Compose database. Use `pnpm lint`, `pnpm typecheck`, and `pnpm test` for Phase 1B changes. The integration tests create and remove their own schema.

For AI changes, read [AI Engine](docs/AI_ENGINE.md). Keep standard tests on the mock or a stubbed transport. Treat prompts and model responses as private and untrusted. Use purpose-based routing and the existing transactional ledger for any request that can incur a provider charge.

For Discovery changes, read [Discovery Engine](docs/DISCOVERY_ENGINE.md). Keep source ingestion account-independent and AI-free. Route feed traffic through the restricted outbound client. Use local PostgreSQL and deterministic transports for standard discovery tests. Run live validation only for explicitly selected public feeds.

For profile recommendations, onboarding, Radar channels, and subscriptions, follow [V1 Personalization](docs/PERSONALIZATION.md). Reuse the canonical Topic Engine subscription model and existing signed jobs. Preserve private legacy labels and require consent before external topic processing.
