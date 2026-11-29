# Lapse authentication reference

Verified from the read-only repository at commit `f85dc6e733bf4f49187517f4ebbdfdef5cabe59c`. Review covered source and example variable names. Runtime and production configuration were outside this review.

| Source | Verified behavior |
| --- | --- |
| `lapse-api/src/auth/auth.controller.ts` and `auth.module.ts` | Custom signup, login, refresh, logout, and current-user routes. Nest JWT uses an environment-provided secret and a 15-minute access lifetime. Separate password-reset flows exist. |
| `lapse-api/src/auth/auth.service.ts` | Uses Argon2 for password hashing and verification. Refresh tokens are hashed in a session-family table. Login, rotation, and revocation use transactions and lock the user first. Reuse revocation commits before a request is rejected. |
| `lapse-api/src/auth/guards/jwt-auth.guard.ts` | Reads a bearer token, verifies it, looks up the user, and checks active status and token version before exposing the identity to handlers. |
| `lapse-api/src/auth/guards/auth-rate.guard.ts` | PostgreSQL upsert tracks an IP and route–keyed window. The guard enforces 20 attempts over 15 minutes and prunes expired entries. |
| `lapse-mobile/src/utils/storage.ts` and `src/context/auth.tsx` | SecureStore persists native sessions. Lapse uses browser localStorage on web, restores sessions at startup, and retains storage through transient errors. |
| `lapse-mobile/src/services/api.ts` | Uses `EXPO_PUBLIC_API_URL`, attaches bearer access, shares a refresh promise, and checks whether the account changed before repeating a protected request. |
| `lapse-api/.env.example` and `lapse-mobile/.env.example` | API example declares database, JWT, CORS, storage, and mail settings. Mobile example declares an API base URL. Production values were not used. |

JARVIS adapts user-first locking, refresh-family replay detection, native secure storage, and single-flight refresh. It uses its own schema, credentials, JWT implementation, and per-process development limiter. Web refresh uses an HttpOnly cookie with exact origin checks. Lapse provided technical reference only.

Phase 6A repeated the source review at `8c69e59bd3495549a74baabb2cf4861b2cd886a3` and scoped its demo to the actual item and renewal contracts. The current API uses ordinary account sessions. [Lapse source review and proposed delegated contract](LAPSE_INTEGRATION.md)
