# Plugin Engine

JARVIS runs a server-registered tool catalog. Each tool has an input validator, a named execution scope, a read or mutation classification, and an expected result shape. Lapse is the approved adapter. The runtime supports disabled, mock and live modes. Live uses delegated read access to a fixed operator-approved HTTPS issuer. See [Live Lapse integration](LAPSE_INTEGRATION.md).

## Connection and local setup

Run the current Knex migrations on local PostgreSQL. Set `JARVIS_LAPSE_MODE=mock` and an independent 32-byte hex `JARVIS_PLUGIN_KEY` in the ignored server environment. Use `JARVIS_LAPSE_MOCK_WRITES=true` to allow simulated writes. Both switches default to off. Connect in **Plugins → Lapse** and enable individual permissions. The connection creates an isolated synthetic identity and demo items. It grants no scopes automatically. Mock connections expire after 30 days. Connecting again after expiry starts a fresh demo identity.

| Grant | Effect |
| --- | --- |
| `items:read` | List, retrieve, search upcoming expirations, or summarize a range. |
| `items:create`, `items:update`, `items:renew` | Review, then separately confirm the corresponding synthetic change. |
| `briefing:read` | With read access and personalization, include up to three expirations over the next seven calendar days in an ordinary daily briefing. |

Read revocation also revokes briefing access. Disconnect invalidates all scopes, erases any stored credentials, drops the synthetic records, and removes access to prior sealed results. Audit metadata survives. Account ownership comes from the authenticated JARVIS session. External identity comes from the adapter, never an email match.

## Execution lifecycle

1. Assistant persistence records a user-authored turn and its durable request ID. An explicit Lapse request runs through the bounded local router. Current permissions are checked and the selected tool and arguments are parsed. The user profile timezone resolves relative dates. Only one tool can run per turn.
2. An owner-locked transaction enforces permissions, expiry, replay rules, and the rolling limit. The default is 12 reserved tool requests per owner per minute. The execution stores a keyed fingerprint binding the selected tool, owner, connection, origin and argument data. A read becomes runnable with a short lease. A write is sealed into a five-minute proposal.
3. The authenticated confirmation endpoint accepts a decision only. It checks the owner, grant, active connection and expiry, then claims the immutable write once. Dispatch revalidates the stored schema and signature under the same account lock as revocation. A handler gets a three-second deadline and the request abort signal. Reads and writes reject oversized or unexpected output. A known rejection can fail cleanly. An ambiguous or interrupted write is held for assessment and never automatically replays.
4. The response renderer shows a bounded projection with local provenance. It never runs instructions found in item names or results. The encrypted result is accessible only when the connection and scopes still qualify. Assistant replays the persisted activity on conversation reload without re-executing the tool.

AES-256-GCM seals proposal and response data with a binding to owner, connection, tool, execution and field. The audit table records only connection, owner, timestamps, scope, tool, request ID and outcome. It excludes encrypted payloads, raw responses, credentials and item titles. Retain tool actions for up to 30 days and audit metadata for up to 90 days. The enabled existing scheduler prunes bounded batches. Operators can also run `pnpm --filter @jarvis/api proactive prune` locally. Deleting a conversation cascades its private executions. Separately retained audits contain metadata only.

## Assistant and privacy

The local router recognizes requests such as “What subscriptions expire next month?” and “Show Lapse items.” A structured create example is `Create expiration item "Domain renewal" on 2027-01-15 in category 1`. The Plugins screen also offers a one-time expiration form when the create grant is available. Other fields, recurring creation, renaming and renewal confirmation use the structured API.

Deterministic reads remain available when AI is disabled or over budget. Opt-in **Allow AI to choose a read-only plugin view** enables the separate approved structured `plugin_routing` route. Its request contains only candidate tool names and a generic presentation category. The model can choose one of two read presentations for the same locally validated arguments. It receives no text from the user turn, date range, private result, owner identifier, or credential and cannot pick a write. Normal Assistant history and memory extraction exclude both sides of the tool turn. Local daily briefing items do not enter AI prompts or notification payloads.

## HTTP API

| Method and route | Operation |
| --- | --- |
| `GET /plugins`, `GET /plugins/:slug` | Approved catalog and current connection, scopes, tool eligibility, mock lookups and pending actions. |
| `POST /plugins/:slug/connect` | Start the mock with `{ "mode": "mock" }`. |
| `DELETE /plugins/:slug/connection` | Disconnect the owned connection. |
| `PATCH /plugins/:slug/permissions/:scope` | Grant or revoke with `{ "granted": true }` or `false`. |
| `POST /plugins/:slug/actions` | Submit a trusted tool identifier, validated `args` and a client-generated UUID `requestId`. Mutations enter review. |
| `GET /plugin-actions/:id` | Owned action state, available results or exact pending changes. |
| `POST /plugin-actions/:id/decision` | Confirm or cancel the pending action by ID. |
| `GET /plugins/:slug/audit?offset=0` | Paginated owner-scoped metadata and links to retained actions. |
| `POST /ai/chat` | Existing NDJSON with an additional `tool` activity event for a locally handled turn. |
| `GET /briefings/latest`, `GET /briefings/:id` | Optional consented local `pluginActivity` projection. |

Example API read arguments include `{ "from": "2027-01-01", "to": "2027-01-31", "categoryId": 1 }` on `lapse.items.upcoming`. Ranges are inclusive and capped at 93 calendar days. See [Lapse contract](LAPSE_INTEGRATION.md).

## Verification

The local test uses an approved mock connection, explicit read and create grants, a next-month Assistant request, an exact synthetic write confirmation, and scope revocation. It also exercises restart persistence, user isolation, recurrence and renewal checks, encrypted payload tampering, ambiguous results, cancellation, budget fallback and the separate briefing grant. The Chromium flow uses synthetic data and covers both themes at 320, 390 and 430 px. [Dark captures](screenshots/phase-6a-dark.jpg) · [Light captures](screenshots/phase-6a-light.jpg)
