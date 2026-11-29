# Lapse integration

Phase 6A uses isolated, synthetic fixtures. The adapter makes no live Lapse calls. JARVIS stores no Lapse passwords, reusable ordinary refresh tokens, JWT signing secrets, or production item copies.

## Verified source review

Reviewed Lapse `main` at `8c69e59bd3495549a74baabb2cf4861b2cd886a3` without writing to that repository. Its NestJS API exposes:

- Custom JWT login, refresh, logout and account routes. `JwtAuthGuard` resolves the account from the bearer token and checks active status and token version. The controller and auth code reviewed expose ordinary account sessions. A delegated OAuth authorize/code exchange, scoped client credentials, and revocation or introspection for plugin grants were unavailable in this source review. [Auth source](https://github.com/andrewcastello168/Lapse/tree/8c69e59bd3495549a74baabb2cf4861b2cd886a3/lapse-api/src/auth)
- Authenticated `GET /user-items`, `GET /user-items/:id`, `POST /user-items`, `PATCH /user-items/:id` and `POST /user-items/:id/renew`. Queries bind to `req.user.sub`. The list returns the owner's collection without a bounded delegated date filter. Its preview and delete endpoints are outside this integration. [User-items source](https://github.com/andrewcastello168/Lapse/tree/8c69e59bd3495549a74baabb2cf4861b2cd886a3/lapse-api/src/user-items)
- Authenticated `GET /categories` and `GET /items` for category and master-item lookup. Custom creation needs an active category and a name. Choosing an active master item supplies its approved category and display name. [Categories](https://github.com/andrewcastello168/Lapse/tree/8c69e59bd3495549a74baabb2cf4861b2cd886a3/lapse-api/src/categories) · [Master items](https://github.com/andrewcastello168/Lapse/tree/8c69e59bd3495549a74baabb2cf4861b2cd886a3/lapse-api/src/items)

Dates are calendar strings in `YYYY-MM-DD`. Lapse evaluates them with a validated IANA timezone using the `x-timezone` header or account timezone. `ONCE` keeps its date, while `NEVER` has no expiration. Recurring items use a positive years, months, or days interval, with each component between 0 and 999. Automatic recurrence resolves the applicable occurrence with month-end clamping. Manual recurring items keep the outstanding expiration until renewed. Renewing requires `expected_expiry_date` equal to the current effective date and a strictly later `new_expiry_date`. The service compares the expected date inside its update transaction. Schedule edits have their own `expectedRenewedThrough` and reset handling. Phase 6A mock updates support item name and category only, and use an opaque optimistic version. Lapse remains responsible for expiration and reminder delivery. The JARVIS contract includes no arbitrary time-of-day reminders. [Calendar model](https://github.com/andrewcastello168/Lapse/blob/8c69e59bd3495549a74baabb2cf4861b2cd886a3/lapse-api/src/expiration/calendar.ts)

## Proposed Phase 6B delegated integration contract v1

These endpoints and behaviors require a separate Lapse implementation and verification before JARVIS enables a live connection.

### Authorization and identity

1. Register JARVIS as an approved server-side OAuth client with an exact HTTPS callback. Start linking in an authenticated JARVIS session. Bind a random, five-minute, single-use state and PKCE S256 verifier to that owner, client, intended issuer and callback. Require a signed-in Lapse user to review requested scopes on Lapse.
2. Implement proposed `GET /oauth/authorize` and `POST /oauth/token` routes in Lapse. The code must be short-lived and single-use. Lapse verifies client, redirected URI, verifier and grant. JARVIS consumes state atomically before exchanging. Verify token issuer, audience, signature or trusted introspection, expiry, subject and allowed scopes. Bind the external identity by issuer and stable Lapse subject. Use an explicit account selection or unlink/relink workflow for account changes.
3. Issue an access token with audience `urn:lapse:integrations:v1`, lifetime at most ten minutes and only the approved integration scopes. Delegate `items:read`, `items:create`, `items:update` and `items:renew` individually. JARVIS briefing consent stays local. Access tokens may be opaque if the Lapse resource server checks the grant and claims on every request. Publish authorization and signing metadata where applicable.
4. If long-lived linkage is needed, rotate a separately issued, restricted refresh family and revoke it on replay. Enforce revoked scope, account suspension and disconnected grant on every resource call. Implement proposed `POST /oauth/revoke` with owner or client binding. JARVIS stores only an encrypted delegated credential or a vault reference, drops it on disconnect, and schedules verified retry of revocation only when appropriate in Phase 6B. Require server-side token validation using Lapse's own independent keys. [OAuth security best current practice](https://www.rfc-editor.org/rfc/rfc9700) · [PKCE](https://www.rfc-editor.org/rfc/rfc7636)

### Proposed resource API

| Route | Minimum delegated scope and contract |
| --- | --- |
| `GET /integrations/v1/identity` | Verified integration subject associated with the caller's grant. Return opaque subject and issuer only. |
| `GET /integrations/v1/items`, `GET /integrations/v1/items/:id` | `items:read`. Owner bound to delegated subject. Bounded cursor and maximum 20 rows per response. Accept an IANA timezone and inclusive date range up to 93 days when filtering. Return validated date-only, category, expiry type, renewal mode, effective date and optimistic version fields. |
| `GET /integrations/v1/categories`, `GET /integrations/v1/master-items` | `items:read`. Bounded active choices needed for verified creation. |
| `POST /integrations/v1/items` | `items:create`. Apply the active master record or explicit custom name/category and validate the typed expiry schedule. |
| `PATCH /integrations/v1/items/:id` | `items:update`. Phase 6B starts with a field allowlist and conditional version check. Expand schedule edits only after the API verifies reset semantics. |
| `POST /integrations/v1/items/:id/renew` | `items:renew`. Verify exact previous date and later replacement in one transaction. |

Every mutation must use a durable idempotency key and request digest scoped to grant and operation. Lapse should return the verified owned result for an identical replay, reject a mismatch, and expose an authorized bounded status lookup before JARVIS enables writes. Avoid retrying an ambiguous request automatically. Lapse must audit and enforce the grant on the resource service side, with no database cross-access. A future JARVIS transport must use a server-configured fixed HTTPS origin, exact operator allowlisting, bounded and schema-checked responses, independent TLS and IP policy, no redirects, and no caller-supplied destination. Ship read-only first. Verify linking, audience, scope, revoke, mismatches and logout across test deployments before enabling any delegated mutation.
