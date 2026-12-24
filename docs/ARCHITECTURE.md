# JARVIS architecture

The current mobile app uses three-step onboarding and four tabs. [V3 services and endpoints](PERSONAL_INTELLIGENCE.md) cover Home, device sessions, scheduled monitors and confirmed Lapse actions. [V1 Personalization](PERSONALIZATION.md) defines the profile, recommendations, and subscription flow. Earlier phase endpoints remain available for legacy clients.

The pnpm workspace contains Expo in `apps/mobile`, a separate [management console](ADMIN_CONSOLE.md) in `apps/admin` and NestJS in `apps/api`. Both clients use the same session and role checks. PostgreSQL and Knex persist accounts and personal preferences. Development uses the local JARVIS Compose database. [Database design](DATABASE.md) describes the current and planned schemas. [Lapse reference](LAPSE_REFERENCE.md) records the source review.

## API

Authentication uses Argon2id with random salts (19,456 KiB, two passes, one lane) and HS256 JWTs with an independent JARVIS key, fixed issuer and audience, and a default 15-minute lifetime. Refresh tokens contain 256 random bits and are stored as SHA-256 hashes. Families have an absolute 30-day lifetime by default. An active-family lookup makes logout effective for access tokens, including tokens issued before rotation. User-first locking serializes refresh, login, and logout for the same account. A concurrent reuse may yield one success followed by a committed family revocation, so the issued successor also becomes unusable. Other families are independent.

Zod validates requests and environment variables. Error responses use `{ error: { code, message, fields? } }`, and authenticated responses use `Cache-Control: no-store`. The rate limiter applies a 60-second window of 30 login requests per IP, five per IP and normalized email, and 12 registrations per IP. This limiter is per process. Deployments with multiple instances need a shared throttle and an explicitly trusted proxy configuration.

| Method and route | Request or behavior |
| --- | --- |
| `GET /health` | Public process health. |
| `POST /auth/register` | Email, password, displayName, and optional deviceLabel. Creates account, profile, preferences, and session. |
| `POST /auth/login` | Email, password, optional deviceLabel. Creates an independent session family. |
| `POST /auth/refresh` | Rotates the native refresh token or the browser cookie. |
| `POST /auth/logout` | Revokes the family identified by the native token or browser cookie. Returns 204. |
| `POST /auth/logout-all` | Bearer authentication. Revokes all families for the caller and returns 204. |
| `GET /auth/me` | Bearer authentication. Returns user ID, email, and creation time. |
| `GET /profile`, `PATCH /profile` | Read or update displayName, optional occupation and description, language, and IANA timezone. |
| `POST /profile/onboarding` | Transactionally saves the profile, optional occupation, interests, goals, and up to eight initial watchlist topics. A completed profile is returned on repeat submission. |
| `GET /interests`, `POST /interests` | List interests or create one with topic and optional priority. |
| `PATCH /interests/:id`, `DELETE /interests/:id` | Update topic, priority, or active status, or remove an owned interest. |
| `GET /goals`, `POST /goals` | List goals or create one with title, optional description, priority, status, and targetDate. |
| `PATCH /goals/:id`, `DELETE /goals/:id` | Update goal fields or remove an owned goal. |
| `GET /preferences`, `PATCH /preferences` | Read or merge theme, notifications.briefing and reminders, discovery.explore, privacy.personalization, and validated voice settings. |

Personal routes require a bearer token. Ownership is derived from the verified session. A different user’s resource ID returns 404. Browser auth requests must come from a configured exact Origin. Browser refresh is bound to an HttpOnly, SameSite=Strict cookie scoped to `/auth`, with Secure on HTTPS. Only loopback HTTP is supported for browser development. Auth responses sent to browsers return the access token and user ID. Native auth sends the refresh token through a JSON field.

## Mobile

The protected Expo Router stack separates signed-out screens, onboarding, and the four signed-in tabs. Registration, login, and account changes use the existing editorial components. The client keeps access tokens in memory, uses SecureStore for native refresh, and uses the browser cookie for web. It restores sessions on startup and shares one pending refresh per app instance. On browsers with Web Locks, auth operations also serialize across tabs. Refresh rejects account changes before repeating protected requests. Network errors preserve an existing refresh credential.

Account profile, interests, goals, and preferences come from the API. Device-scoped preview data is kept in an account-scoped AsyncStorage key. Anonymous Phase 1A preview data stays separate from account data. Assistant conversation history is stored in the account database and current streams are rendered in app memory. In live mode, the API sends bounded chat context to the configured provider. The welcome, typography, themes, orb, and motion settings still follow the [Design system](DESIGN_SYSTEM.md).

Phase 1B stores preferences for future notifications, discovery exploration, and personalization. Phase 2 connects Assistant. Phase 6A adds backend-driven plugin state with a labeled Lapse mock. Phase 7 connects foreground voice turns to the same Assistant and conversation history. The future integration boundary is the API, with separate credentials and privileges for each service.

## Development boundaries

Node.js 24.22.3, pnpm 11.25.0, Expo SDK 58, and PostgreSQL 17 remain in use. The API validates runtime configuration before opening its listener. Production provisioning requires an independent Supabase database role, HTTPS, same-site browser domains, a production JWT key, and shared login throttling. The checked-in Knex configuration is for local development.

## Verification

The local Node test runner applies and rolls back migrations in its own PostgreSQL schema. It exercises account creation and validation, normalized uniqueness, credential rejection, expiry, rotation, reuse under concurrency, revocation, scoped edits, rate limiting, and cookie and origin restrictions.

Chromium verified registration, signed-out and pre-onboarding routes, saved onboarding, profile edits, interest and goal changes, appearance persistence, cross-tab restoration, and both sign-out methods at 320, 390, and 430 px. [Phase 1B browser captures](screenshots/phase-1b-accounts.jpg) use a disposable test account. Native device behavior remains unverified.

## Phase 2 AI Brain

The `apps/api/src/ai` module manages authenticated chat and usage, purpose routes, provider-specific transport, timeouts, and transactional accounting. Inference accepts only approved server configuration. [AI Engine](AI_ENGINE.md) documents the NDJSON endpoint, pricing and concurrency rules, mock verification, and InferHub integration.

Phase 2 established authenticated streaming. Phase 3 moves transcript history to the server. It handles provider errors, cancellation, and retry and renders Markdown without running model instructions. The mobile settings surface reads provider configuration and per-user daily and monthly budget data from the API.


## Phase 3 Persistent Assistant

The protected conversation, memory, and project APIs derive ownership from the active session. The Assistant controller creates a durable request and publishes the completed reply only after the Phase 2 AI Engine settles it. Interruptions retain their status, with a lease for crash recovery and explicit retry using a new ID. Context comes from owned server records. No database transaction remains open during inference.

Personal uses owned memory and project APIs. Its privacy settings let the user choose personalization, automatic extraction, optional auto-confirmation, and transcript retention independently. The worker uses the same provider routes, budgets and accounting as interactive chat. [Memory Engine](MEMORY_ENGINE.md) · [Context Engine](CONTEXT_ENGINE.md) · [AI Engine](AI_ENGINE.md)

Chromium exercised the exported web app with local PostgreSQL and the mock provider. The walkthrough covered persistence after reload, search, rename, archive and restore, memory consent and provenance, correction, project creation, and deletion. The captures show dark and light themes at 320, 390, and 430 px. Native device behavior and live InferHub still need verification. [Dark browser captures](screenshots/phase-3-dark.jpg) · [Light browser captures](screenshots/phase-3-light.jpg)


## Phase 4A Public discovery

The Discovery module fetches registered public RSS and Atom feeds with a restricted HTTPS transport and stores shared sources, articles, and health. A local opt-in scheduler and operator CLI use the same lease-based poller. Read routes require an account, while the collector has no account or AI Engine dependency. Radar and Home show latest public articles. Personalized Radar, subscriptions, and automatic registration belong to later phases. [Discovery Engine](DISCOVERY_ENGINE.md)

## Phase 4B Personalized Radar

The ranking worker runs independently of collection. It shortlists recent candidates using local authorized signals and only batches qualifying public snippets through the existing AI Engine after separate consent. Private feed, feedback, and subscription APIs use the authenticated account. Ranking leases, checkpoints, and budget admission apply equally to the local worker and operator command. [Radar Engine](RADAR_ENGINE.md)

## Phase 4C topics and discovery

Private Radar watchlists can link to public canonical topics. A dedicated leased worker resolves nominations, caches expansion, measures shared coverage and optionally searches for new feeds. It enters validated approved feeds through the existing collector registry. The poller's source schedule stays independent of all topic jobs. Radar combines public keywords, equivalent aliases and mapped-source candidate hints with private account signals inside JARVIS. [Topic Engine](TOPIC_ENGINE.md) · [Source Discovery](SOURCE_DISCOVERY.md)

## Phase 5 proactive intelligence

Separate worker passes generate briefings, evaluate alerts, submit push attempts and check provider receipts. The account's local day and preferences govern scheduling. Briefings read already-ranked public articles and use local context or a consented, bounded AI excerpt selection. In-app events are independent of push. Device registration binds encrypted tokens to authenticated session families and revisions. Mobile keeps the Home bell and inbox inside the existing protected stack. [Proactive Engine](PROACTIVE_ENGINE.md) · [Notification Engine](NOTIFICATION_ENGINE.md)

## Phase 6A plugins

The trusted registry and owner-scoped engine authorize one bounded tool per explicit Assistant turn. Local tool turns have separate provenance, are excluded from AI chat context and memory extraction, and use encrypted execution data. Mock writes require a separate, idempotent confirmation. Briefings can include a small authorized projection on a separate opt-in. Phase 6B live Lapse is postponed. [Plugin Engine](PLUGIN_ENGINE.md) · [Lapse integration](LAPSE_INTEGRATION.md)

## Phase 7 Voice Assistant

Voice Mode uses device recognition and submits only the final text to the existing Assistant stream. It reuses the voice conversation channel, context policies, and text inference ledger. The platform speech engine can automatically read a completed reply. [Voice Mode](VOICE_ENGINE.md)

## Production V1

V1 adds a TLS-enabled hosted connection, signed bounded job endpoints and database-owned Cron scheduling. Hosted instances suppress the local timer loops. [Production operation](PRODUCTION_V1.md)

## V1 personalized experience

The three screens collect background, topics and briefing preferences. The client caches draft topic batches. The server validates selections and atomically updates profiles, preferences and canonical watchlists on completion. See [V1 Personalization](PERSONALIZATION.md) for the API contract and limits.

The first screen after completion is Radar. It can read existing matching articles while a personalized ranking is pending. Missing coverage uses shared topic jobs. Source polling remains account-independent. Legacy clients retain their bounded collection and onboarding endpoints.

Home uses ranked items, briefings, important alerts, topic status and active goals from the account APIs. Assistant opens with local suggestions drawn from the account’s profile, goals, and followed channels. Personal links to the existing editing and consent controls. The experience reuses the existing schema.
