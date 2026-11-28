# JARVIS architecture

The pnpm workspace contains Expo in `apps/mobile` and NestJS in `apps/api`. PostgreSQL and Knex persist accounts and personal preferences. Development uses the local JARVIS Compose database. [Database design](DATABASE.md) describes the current and planned schemas. [Lapse reference](LAPSE_REFERENCE.md) records the source review.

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
| `POST /profile/onboarding` | Transactionally completes displayName, language, timezone, interest topics, and goal titles. A completed profile is returned on repeat submission. |
| `GET /interests`, `POST /interests` | List interests or create one with topic and optional priority. |
| `PATCH /interests/:id`, `DELETE /interests/:id` | Update topic, priority, or active status, or remove an owned interest. |
| `GET /goals`, `POST /goals` | List goals or create one with title, optional description, priority, status, and targetDate. |
| `PATCH /goals/:id`, `DELETE /goals/:id` | Update goal fields or remove an owned goal. |
| `GET /preferences`, `PATCH /preferences` | Read or merge theme, notifications.briefing and reminders, discovery.explore, privacy.personalization, and voice.transcript and haptics. |

Personal routes require a bearer token. Ownership is derived from the verified session. A different user’s resource ID returns 404. Browser auth requests must come from a configured exact Origin. Browser refresh is bound to an HttpOnly, SameSite=Strict cookie scoped to `/auth`, with Secure on HTTPS. Only loopback HTTP is supported for browser development. Auth responses sent to browsers return the access token and user ID. Native auth sends the refresh token through a JSON field.

## Mobile

The protected Expo Router stack separates signed-out screens, onboarding, and the five signed-in tabs. Registration, login, and account changes use the existing editorial components. The client keeps access tokens in memory, uses SecureStore for native refresh, and uses the browser cookie for web. It restores sessions on startup and shares one pending refresh per app instance. On browsers with Web Locks, auth operations also serialize across tabs. Refresh rejects account changes before repeating protected requests. Network errors preserve an existing refresh credential.

Account profile, interests, goals, and preferences come from the API. Device-scoped preview data is kept in an account-scoped AsyncStorage key. Anonymous Phase 1A preview data stays separate from account data. Assistant conversation history stays in memory for the current session. In live mode, the API sends bounded chat context to the configured provider. The welcome, typography, themes, orb, and motion settings still follow the [Design system](DESIGN_SYSTEM.md).

Phase 1B stores preferences for future notifications, discovery exploration, and personalization. Phase 2 connects Assistant. Radar, Voice, memory, and plugins continue to use labeled previews. The future integration boundary is the API, with separate credentials and privileges for each service.

## Development boundaries

Node.js 24.22.3, pnpm 11.25.0, Expo SDK 58, and PostgreSQL 17 remain in use. The API validates runtime configuration before opening its listener. Production provisioning requires an independent Supabase database role, HTTPS, same-site browser domains, a production JWT key, and shared login throttling. The checked-in Knex configuration is for local development.

## Verification

The local Node test runner applies and rolls back migrations in its own PostgreSQL schema. It exercises account creation and validation, normalized uniqueness, credential rejection, expiry, rotation, reuse under concurrency, revocation, scoped edits, rate limiting, and cookie and origin restrictions.

Chromium verified registration, signed-out and pre-onboarding routes, saved onboarding, profile edits, interest and goal changes, appearance persistence, cross-tab restoration, and both sign-out methods at 320, 390, and 430 px. [Phase 1B browser captures](screenshots/phase-1b-accounts.jpg) use a disposable test account. Native device behavior remains unverified.

## Phase 2 AI Brain

The `apps/api/src/ai` module manages authenticated chat and usage, purpose routes, provider-specific transport, timeouts, and transactional accounting. Inference accepts only approved server configuration. [AI Engine](AI_ENGINE.md) documents the NDJSON endpoint, pricing and concurrency rules, mock verification, and InferHub integration.

The mobile Assistant keeps a bounded session history and uses an authenticated stream. It handles provider errors, cancellation, and retry and renders Markdown without running model instructions. The mobile settings surface reads provider configuration and per-user daily and monthly budget data from the API.
