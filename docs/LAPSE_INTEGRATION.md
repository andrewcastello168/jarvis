# Live Lapse integration

JARVIS supports disabled, mock and live modes. Disabled is the default. Live is read-only. Lapse owns item data, recurrence, reminders and notifications. JARVIS has no Lapse database access. The adapter follows Lapse commit [823a6d9](https://github.com/andrewcastello168/Lapse/commit/823a6d9d3cbbd2153032e2e98f2471f80f5303c1) and its [integration documentation](https://github.com/andrewcastello168/Lapse/blob/823a6d9d3cbbd2153032e2e98f2471f80f5303c1/docs/JARVIS_INTEGRATION.md) and [OpenAPI contract](https://github.com/andrewcastello168/Lapse/blob/823a6d9d3cbbd2153032e2e98f2471f80f5303c1/docs/lapse-integration.openapi.json).

## Configure a staging connection

1. Use a Lapse instance with the delegated OAuth and integration CRUD migrations applied. Enable its integration issuer and RSA signing key according to the upstream integration documentation.
2. Register a confidential Lapse client with exactly the `items:read` scope and the HTTPS JARVIS API URL ending in `/oauth/lapse/callback`. Generate an independent 32-byte base64url client secret. Store the secret on the JARVIS API and register its digest using Lapse's operator command. The callback belongs to the JARVIS **API**. The issuer is the public HTTPS origin of the **Lapse API**.
3. Apply JARVIS migration `202612060013_lapse_live.cjs` with the normal Knex migration runner. Keep the database encryption key stable across API instances. Replacing the key without migrating the ciphertext requires users to relink.
4. Configure the following **JARVIS API** variables. Keep secrets in the API environment. Expo only needs its existing JARVIS API URL. For a browser, configure the JARVIS web origin in the existing CORS and secure-session settings and serve the SPA route at the configured web return URL.
5. Start JARVIS in staging, open **Plugins → Lapse**, connect, and approve read access on Lapse. Start and finish the connection from the same authenticated JARVIS session. On native, tap **Return to JARVIS** on the callback page.

| Variable | Value |
| --- | --- |
| `JARVIS_LAPSE_MODE` | `live` for staging or deployment. Use `mock` with a local database for synthetic items, or leave `disabled`. |
| `JARVIS_LAPSE_ISSUER` | Exact origin such as `https://lapse-api.example.com`, without a trailing slash, path or port. |
| `JARVIS_LAPSE_CLIENT_ID` | Approved Lapse client identifier, such as `jarvis-staging`. |
| `JARVIS_LAPSE_CLIENT_SECRET` | Independent 32 random bytes encoded as 43 unpadded base64url characters. Use the same original value supplied to Lapse's registration command. |
| `JARVIS_LAPSE_REDIRECT_URI` | Exact registered callback such as `https://jarvis-api.example.com/oauth/lapse/callback`. |
| `JARVIS_LAPSE_WEB_RETURN_URL` | Optional exact HTTPS route such as `https://jarvis.example.com/integration/lapse`. Required to link from the browser. |
| `JARVIS_PLUGIN_KEY` | Independent 32 random bytes encoded as 64 hex characters. Used by the existing AES-256-GCM storage. |
| `JARVIS_PLUGIN_REQUESTS_PER_MINUTE` | Existing per-account tool cap. Defaults to 12. |

## Linking, refreshing and unlinking

- `POST /plugins/lapse/link` accepts an authenticated `{ "surface": "web" }` or `{ "surface": "native" }` and returns the fixed-issuer authorization URL and expiry. Five attempts per account per five minutes. JARVIS ties random state and a sealed PKCE verifier to the authenticated user and session family.
- `GET /oauth/lapse/callback` validates and consumes state and checks the exact `iss`, including denial callbacks. It exchanges the single-use code through Basic client authentication and PKCE S256. JARVIS verifies signing metadata, the RS256 JWT, client, audience, read scope, lifetime, grant and family claims, and the delegated identity response. Tokens and codes stay off mobile and web app URLs.
- The callback hands the app a random, short-lived proof. The authenticated `POST /plugins/lapse/link/finish` accepts `{ "link": "<proof>" }` once from the same user and session family. Successful linking stores owner- and connection-bound ciphertext and a digest of the issuer and pairwise subject. It grants local item reads only.
- JARVIS rotates credentials before the 10-minute access token expires, within the initial 30-day grant lifetime. A PostgreSQL fence permits one refresh at a time across instances. An uncertain exchange clears the old encrypted credential and requires relinking. Caller timeouts are bounded and exchange requests are never automatically replayed.
- `DELETE /plugins/lapse/connection` blocks local access and clears stored results before attempting upstream revocation. An upstream HTTP 200 confirms the revocation request under Lapse's idempotent contract. Otherwise the API returns `unconfirmed` and the user can revoke from Connected apps in Lapse. Lapse suspensions and revoked grants are detected on subsequent delegated reads or refresh.
- Outbound server requests use the pinned, operator-approved HTTPS issuer, DNS pinning, public address checks, verified TLS, no redirects and bounded bodies. Requests, callback query strings and response bodies must be excluded from external logging or tracing where the operator controls those settings.

## Reading items

`GET /integrations/v1/items` lists expiration items, meetings and events. Meetings are Lapse events. The JARVIS adapter preserves the account IANA timezone, paired inclusive date filters (up to 93 days), category filter, and kind across pages. It follows at most four pages of up to 20 records, including empty pages with a continuation cursor, and marks a truncated result. `GET /integrations/v1/items/:id` retrieves a single owned item. Lapse resolves effective expiration dates and occurrence timelines.

Try “What expires next month?”, “Show my Lapse meetings this week”, or “Apa saja jadwal rapat minggu depan?”. Assistant saves the tool reference and displays minimized, encrypted result cards. Reopening a conversation reads the saved projection without contacting Lapse. After one hour without a successful verified read, projections are hidden until the next verified read. On disconnect, observed remote revocation, or revoked JARVIS permissions, the content is hidden immediately. Stored projections expire after 30 days and only contain fields needed for display. Notes, meeting links, reminder text and delegated credentials are excluded from projections. Private records stay outside AI context, memory extraction and push previews. Live create, update, renew and delete are unavailable.

Briefing integration requires both `items:read` and separate local `briefing:read`, plus the user's existing personalization and briefing preferences. JARVIS can include up to three verified items. Lapse continues to deliver its own reminders.

## Verify and roll back

Run the JARVIS local PostgreSQL suite with synthetic fixtures. To smoke test a staging pair, connect test accounts, verify a known renewal and event across a timezone boundary, confirm reopening a chat does not trigger a new read, opt into briefings, and revoke access in Lapse. Verify that a subsequent access requires reauthorization and past results are hidden. Repeat on a physical Android and iOS device to verify browser-to-app return. Disable live mode to stop new provider access. Unlink active live grants and verify upstream revocation before rolling back the additive database migration. Neither rollback nor unlink affects ordinary Lapse account sessions.

### Browser rollout blocker

Chromium reached the Lapse authorization page at the pinned commit. Its login form submitted `Origin: null` under Lapse's `Referrer-Policy: no-referrer`. The Lapse server requires its exact origin and responded `403 invalid_request`. Keep live mode off for users until the Lapse browser flow preserves the same-origin form submission and passes its existing origin and CSRF checks. Retest against the deployed Lapse revision in staging, then verify the native return on Android and iOS.
