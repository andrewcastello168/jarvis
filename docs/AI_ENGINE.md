# AI Engine

With migration 17, owners can configure fixed and custom providers, model capabilities, primary routes and optional fallback routes through the [Admin Console](ADMIN_CONSOLE.md). Follow [the current setup guide](CONSUMER_V2.md) for live configuration. The environment settings below remain available for existing deployments. Explicit routes take priority over the deployment defaults below. Personal credentials are restricted to matching provider routes and recorded separately in the same ledger.

V1 uses the structured purposes `interest_recommendation` and `interest_validation`. Map them in `JARVIS_AI_ROUTES_JSON` to an approved structured-output model in `JARVIS_AI_MODELS_JSON`. The existing InferHub adapter, pricing ceilings, budgets, and consent checks apply. See [V1 Personalization](PERSONALIZATION.md).

Phase 2 connects Assistant chat to a provider-independent engine. `AiProvider` defines non-streaming completion, streamed text and token usage, optional catalog discovery, and cancellation via `AbortSignal`. Model configuration declares supported streaming and structured output, the output-limit parameter, token limits, timeout, enabled status, and price ceilings. Trusted backend callers can supply a JSON schema and a validation function. The engine checks the returned JSON against the caller’s validator before handing it back to the feature.

## Model routing

A server-controlled map selects one enabled allowlisted model for each purpose. Phase 3 runs `assistant_chat` and the optional structured `memory_extraction` route. Phase 4B adds the optional structured `radar_scoring` route. Phase 5 adds the optional structured `daily_briefing` route. The reader can request `article_classification` and `article_summary` for one article. Shared ingestion remains deterministic. The console tester uses the ledger purpose `provider_probe`. Custom compatible hosts use the existing adapter.

The existing InferHub adapter targets the fixed `https://api.inferhub.dev/v1` endpoint, Bearer authentication, and OpenAI-compatible chat completions. The adapter reads SSE frames, including in-stream errors and usage, and requires the stream terminator. Standard requests omit `x-max-input-price`, `x-max-output-price`, `X-InferHub-Strict-Status` and `X-InferHub-No-Queue`. Fixed and automatic bids send all four headers with prices in USD per million tokens. Use each model ID exactly as returned in the catalog. InferHub IDs can be a single name or include a provider prefix separated by a slash. JARVIS makes no model substitutions. InferHub can route the approved model among its eligible serving publishers. [InferHub docs](https://inferhub.dev/docs)

`pnpm --filter @jarvis/api ai:catalog` explicitly reads `GET /v1/models` and prints IDs for operator review. A call with the server key sees the catalog available to that key. Discovery makes no configuration changes, and adding a model to the catalog does not make it available to Assistant. Configure capabilities and a pricing mode separately for each approved model. `streamUsageOption` sends OpenAI’s optional `include_usage` request field. Enable it only for a model whose compatibility you have verified. Reported token usage is read whenever present. [InferHub API reference](https://inferhub.dev/docs/api)

## Local configuration

Create the Phase 1B environment as described in the README and run the current Knex migrations on the local Docker Compose PostgreSQL database.

For isolated local testing, set `NODE_ENV=development` and `JARVIS_AI_MODE=mock` in the ignored root `.env` and start the API. The mock is deterministic, uses no key, and makes zero external calls. Its usage is labeled simulated and the default model incurs zero charge. The default mode is `disabled`.

For InferHub, use `JARVIS_AI_MODE=inferhub`, set `JARVIS_INFERHUB_API_KEY` on the server, populate the allowlist and route map, and restart the API. The key stays in the environment or secret manager. The database stores the reference `env:JARVIS_INFERHUB_API_KEY`. Missing credentials make chat unavailable without reserving budget. The provider URL is fixed in code. Enable egress to `api.inferhub.dev` in a restricted deployment. Standard tests never need that host.

| Variable | Format and default |
| --- | --- |
| `JARVIS_AI_MODE` | `disabled`, `mock`, or `inferhub`. Default `disabled`. |
| `JARVIS_INFERHUB_API_KEY` | Server-only key. Blank by default. |
| `JARVIS_AI_MODELS_JSON` | JSON array of approved model objects. Mock mode routes one built-in model to chat, memory extraction, and Radar scoring. |
| `JARVIS_AI_ROUTES_JSON` | Map from purpose to enabled model ID, such as `{"assistant_chat":"upstream/model-id"}`. |
| `JARVIS_AI_USER_DAILY_MICROS` | Default personal UTC-day limit, 1,000,000 micros. |
| `JARVIS_AI_USER_MONTHLY_MICROS` | Default personal UTC-month limit, 10,000,000 micros. |
| `JARVIS_AI_APP_DAILY_MICROS` | App-wide UTC-day limit, 10,000,000 micros. |
| `JARVIS_AI_APP_MONTHLY_MICROS` | App-wide UTC-month limit, 100,000,000 micros. |
| `JARVIS_AI_REQUESTS_PER_MINUTE` | Accepted requests per user over a rolling minute. Default 8. |
| `JARVIS_AI_USER_CONCURRENCY` | Per-user active requests. Default 1. |
| `JARVIS_AI_APP_CONCURRENCY` | App-wide active requests. Default 8. |
| `JARVIS_CONTEXT_TOKENS` | Upper bound for personal excerpts and earlier turns. Default 2400. |

Each model object requires `id`, `name`, `enabled`, `streaming`, `maxInputTokens`, `maxOutputTokens`, and `timeoutMs`. For InferHub Standard set `"providerPricing": true` and omit both rates. Otherwise supply `inputMicrosPerMillion` and `outputMicrosPerMillion`. Optional properties are `adaptiveBidding` (InferHub only), `structuredOutput`, `streamUsageOption`, `outputParameter` (either `max_tokens` or `max_completion_tokens`), and `cachedMicrosPerMillion`. Both rates must be positive for live models with bids. For example, a verified price ceiling of $0.50 per million input tokens is expressed by `inputMicrosPerMillion: 500000`. This describes the unit rather than quoting the price of any model. Set budgets to amounts you have approved, and use provider-side key allowlists and budget controls as a separate boundary. Personal budget overrides are operator-managed rows in `jarvis_budgets`.

## Authenticated API

| Endpoint | Contract |
| --- | --- |
| `GET /ai/config` | Provider configured status, approved enabled models, and the selected Assistant model. The status indicates configuration, not a live health probe. |
| `GET /ai/usage` | The signed-in user’s daily and monthly requests, known token counts, cost totals by source, and remaining personal budget. Application-wide financial settings stay server-side. |
| `POST /ai/chat` | Accepts `conversationId` and `requestId` UUIDs with `message` (up to 4,000 characters) or the latest unfinished request as `retryOf`. The server selects the model and assembles history. |

The chat response uses UTF-8 NDJSON. Each line is a source-category `context` event, a text `delta`, a terminal `done` containing request ID and accounting, or a terminal sanitized `error` with code, message, and retryability. Admission failures use the regular API error envelope and HTTP status 400, 402, 409, 429, or 503 as applicable. After headers are sent, failures appear in the stream. Clients abort the HTTP response to stop generation. A disconnect aborts the provider and settles the request. The server writes the reply before the terminal event. On disconnect, reload the owned transcript to confirm its status before retrying.

## Conversation lifecycle API

| Method and route | Behavior |
| --- | --- |
| `GET /conversations`, `POST /conversations` | List/search recent or archived chats by title, or create a text chat. List queries accept `q`, `archived`, and `offset`. |
| `GET /conversations/:id` | Read conversation metadata and up to 40 turns. Use the returned `before` sequence to page back. Each turn includes request ID, prompt ID, status, channel, and a model when that attempt completes. |
| `PATCH /conversations/:id` | Rename, archive or restore. Archived chat is read-only until restored. |
| `DELETE /conversations/:id`, `DELETE /conversations/expired` | Delete a transcript or explicitly purge the caller's expired transcripts. |

A durable attempt and user turn are stored before reservation. The API processes one generation at a time per chat and uses the ledger to enforce the broader limits. Failed or stopped attempts retain their state. A stale lease becomes interrupted during read or the next send. Reusing an accepted request ID does not call the provider again. An explicit retry targets the last unsuccessful attempt with a new ID and reuses its original persisted prompt. Previously billed attempts remain in the ledger.

## Usage and admission

Accounting uses integer USD micros, including the documented minimum charge on potentially billed live requests. InferHub settles in USDC. Incoming messages are capped by byte length plus framing overhead, and the provider call receives the configured output limit. JARVIS reserves for the entire permitted input and output at the configured rates or the local Standard reserve rates, subject to the minimum. Use a conservative configured input ceiling for the approved model and account for any provider-side prompt transformations. A returned token count above the selected limit is treated as a provider failure.

A PostgreSQL transaction and application-scoped advisory lock serialize budget checks, concurrency admission, rate checks, and idempotency across instances. The request ID is unique per user. A repeated accepted ID cannot initiate new upstream work. Daily and monthly windows use UTC and attribute spend to the reservation time. The app and personal caps include pending reservations. The API guards positive spend even if concurrent calls enter together.

A documented `usage.cost` is a provider-confirmed charge. With bids or configured rates, complete token counts without a cost yield an estimate at the accepted bid or configured rates. With Standard pricing, missing cost keeps the reservation held even if token counts are available. The estimate keeps the ordinary input cap for cached tokens. The vendor’s final bill can differ. If an interruption, timeout, or unknown outcome has no confirmed cost, the original reserve stays charged in the budget as an unreported hold. Known unbilled rejections release the hold. An expired activity lease frees concurrency on subsequent API activity while keeping its budget hold. A later trusted settlement can reconcile it. The optional Phase 3 memory worker uses the same ledger. It dispatches only after successful chat settlement and consent checks.

### InferHub pricing

Select **AI Engine → Model Library → Settings → InferHub pricing**. The choice applies to every route sharing this model, including background work. Existing fixed and automatic bids stay in effect until explicitly changed.

- **Standard · No bid** is the default for newly added InferHub models in Admin. It leaves price selection to the provider. Local budget checks use $0.20 input and $0.80 output per million tokens, or higher catalog rates for the same model when available, calculated separately per direction. These are reservation floors only. Actual charges can exceed the reserve. Use provider-side spending limits or a bid if you need price protection.
- **Fixed bid** sends both user-defined prices on the first request.
- **Automatic bid** starts low and can raise the offer up to the two user-defined limits.

For the InferHub preset, `adaptiveBidding: true` offers 5%, 25%, 50% and 100% of each approved ceiling, rounded down to whole micros with a floor of one micro. Duplicate pairs are skipped. Only an unambiguous HTTP 402 `no_provider_under_bid` before any output advances the bid. Exhaustion releases the reservation and returns `PROVIDER_BID_LIMIT` without switching models. Other errors never increase the bid. The original deadline, maximum reservation, request ID and capacity retry allowance apply across all attempts. Each new request starts at the lowest tier.

`GET /admin/ai` returns `inferhubBidDefaults` and `supportsProviderPricing`. The owner can omit both rates together in `PUT /admin/ai/providers/inferhub` when enabling adaptive bidding, or specify both as positive integer micros per million. For Standard send `providerPricing: true` without prices, cached rates or automatic bidding. Existing non-null rate columns store zero in this mode. Only the explicit capabilities flag enables Standard. Deploy API and workers before saving with the updated console. No schema migration is needed.

An explicit InferHub `no_capacity` takes precedence over the broader `rate_limit` class. The model has no available offer for this request. Price constraints, unavailable providers and cooldowns are possible. The error alone cannot establish a specific cause or prove zero charges. JARVIS records `PROVIDER_SATURATED`, holds the reservation and stops without a retry, bid increase or fallback. The same safeguard applies to errors inside JSON and streamed responses.

InferHub’s `429 capacity_saturated` in `error.code` or `error.error_class` permits a retry at the same bid after a bounded delay (one by default, configurable from zero to three). JARVIS reads `Retry-After` as seconds or an HTTP date. With no header it waits two seconds. It skips that retry for invalid hints, delays over ten seconds, waits that cannot fit within the model deadline, conflicting codes or indications of usage or output. Rate limits and generic 429s do not raise InferHub bids or retry the same model. An expressly configured managed fallback still requires an unbilled refusal before any output. An error reported inside an accepted stream cannot authorize a replay.

In **AI Engine → Request logs**, `PROVIDER_SATURATED` identifies explicit capacity exhaustion, `PROVIDER_RATE_LIMITED` identifies a provider request limit and `PROVIDER_BUSY` covers unspecified 429s and legacy errors. Old rows cannot distinguish these cases. **No debit recorded** means JARVIS released its reservation. **Budget held** means the outcome is uncertain. Check the provider account to reconcile actual charges before retrying interrupted requests.

Catalog reads can retry once. Ambiguous POST outcomes are surfaced for a deliberate user retry. A user retry starts a new request and reserves its own budget. [InferHub routing and pricing](https://inferhub.dev/docs)

## Privacy and scope

InferHub and its upstream services process messages sent in live mode. The server uses owned, relevant records under a bounded context budget and a separate generic system instruction. Personalization off excludes all earlier turns and saved personal context. The server ignores client-supplied history by rejecting the legacy request shape. Upstream data handling is governed by the provider and upstream policies. [InferHub privacy policy](https://inferhub.dev/privacy)

JARVIS stores account-owned chat transcripts separately from the metadata-only PostgreSQL usage ledger. Prompts, responses, passwords, keys, and authorization headers are excluded from logs and usage rows. The mobile app renders provider output as text and supported Markdown. Code can be copied. Links and HTML stay inert, remote images are not loaded, and responses cannot execute tools or actions. Assistant uses an authenticated access token, while refresh credentials stay in the existing browser-cookie or SecureStore flow.

See the [conversation and context design](CONTEXT_ENGINE.md) and the [memory worker and lifecycle](MEMORY_ENGINE.md). Voice remains a preview. Live integrations require separately verified authorization. Production deployment still needs approved models, verified limits and rates, provider credentials and egress, and live integration validation.

## Browser verification

Chromium exercised authenticated streaming, Markdown and code copying, stopping and retrying a response, approved model settings, and token and budget totals against the local mock. The budget and provider error screenshots use simulated HTTP responses. Layout checks covered 320, 390, and 430 pixel viewports across dark and light themes. [Assistant, model settings, and usage](screenshots/phase-2-assistant-usage.jpg) · [Budget and provider states](screenshots/phase-2-assistant-errors.jpg)

Radar batches use the same usage ledger and have lower admission priority than interactive Assistant. The worker checks opt-in, derives grounded reasons from local matches, and supplies only public snippets and match labels. [Radar Engine](RADAR_ENGINE.md)

## Phase 4C topic routes

`topic_resolution`, `topic_expansion` and `topic_source_relevance` require approved structured-output models. The engine validates shortlist IDs and source evidence against its input. Requests contain only eligibility-checked public labels and bounded public metadata. Topic jobs use existing ledger reservations, app and account budgets, cancellation and interactive-first admission. Separate web search accounting uses request quotas and provider reservations. [Source Discovery](SOURCE_DISCOVERY.md)

## Phase 5 briefings

A user must opt in to the briefing route in notification preferences. It selects verbatim extracts from bounded public snippets supplied by the server. Local matching can choose which public items qualify, with only coarse categories sent to the provider. The `daily_briefing` reservation is durable and avoids AI replay after interruption. Interactive Assistant can preempt in-process briefing work. Deterministic selection remains available when inference fails or exceeds budget. [Proactive Engine](PROACTIVE_ENGINE.md)

## Phase 6A plugin routing

The optional `plugin_routing` route uses an approved structured-output model and existing request accounting. Opted-in requests carry a generic presentation category and two fixed read-only tool names. Arguments and results are handled locally. Tool transcripts stay outside AI chat and memory extraction. Budget rejection, disabled AI or invalid output falls back to deterministic routing. [Plugin privacy and execution](PLUGIN_ENGINE.md)

## Phase 7 voice turns

The device converts speech into text. The final message uses the same authenticated Assistant stream, context privacy rules, reservations and usage ledger as typed messages. Device speech playback adds no Assistant request. Private mock tool turns are excluded from playback and ordinary model context. [Voice Mode](VOICE_ENGINE.md)

## Admin workspaces and routing migration 18

Read [the setup steps](CONSUMER_V2.md#ai-engine). Apply `202612240018_ai_routing.cjs` before starting the updated API and Admin. Back up first, stop older writers and roll out the same version to API replicas and workers. Do not roll old code back over a multi-model configuration. The migration is forward-only to retain ordered targets and execution history. It adds columns and indexes to existing tables and translates legacy `fallback` entries to a one-element `fallbacks` array. Off, inherited and deployment routes remain distinct. Existing usage rows keep their original IDs and appear as individual requests because their previous fallback relationships cannot be reconstructed reliably.

If the API reaches a migration 17 database, AI Engine opens in read-only mode. `GET /admin/ai` reports `migrationRequired` based on the columns visible on the active PostgreSQL search path. Admin can read saved routes, providers, models and historical charges. Catalog refresh, edits and paid tests return `503 AI_MIGRATION_REQUIRED` before invoking a provider. This mode is for diagnosis during upgrades. Keep inference traffic and workers stopped until migration 18 is complete.

For an existing Supabase installation, check the latest migration from an authorized SQL Editor session. The runtime role does not have access to migration history.

```sql
select name from jarvis.jarvis_knex_migrations order by id desc limit 1;
```

If the latest migration is `202612230017_consumer.cjs`, follow the [backup and migration procedure](PRODUCTION_V1.md#3-rehearse-then-apply-migrations) using the migration role. Select **Check again** in Admin after the migration. If migration 18 is already recorded and the warning remains, verify the running API's project, database and schema before taking further action.

- `GET /admin/ai` supplies supported purposes, redacted providers, last catalog snapshots and probe results. The API accepts catalog prices only when a provider supplies numeric `pricing.input_usd_per_million` and `pricing.output_usd_per_million`. ID-only catalogs and ambiguous pricing units remain unpriced. This is an optional extension, with no assumption that InferHub exposes those fields. Bid limits are not quotes. The example assumes 1,000 input and 250 output tokens before fees or minimum charges.
- `PUT /admin/ai/routes/:purpose` accepts `route` and the current policy `version`. The new console always sends a version to prevent lost updates. Legacy clients may send one `fallback`. The ordered API supports one primary and up to nine fallbacks with optional `enabled` flags. Model attempts exclude provider-level capacity retries and price negotiation inside a single reservation. Each dispatched model has its own admission checks and ledger reservation, so existing account quotas may stop a chain early. Provider configuration retains the limit of 50 configured models per provider.
- `POST /admin/ai/routes/:purpose/prompt` runs an owner-authorized test against the saved policy. `POST /admin/ai/providers/:vendor/prompt` restricts a test to the requested model. These calls use the normal ledger and allow HTTP disconnect cancellation. A disconnect can still incur charges. The client never sends a prompt to simulate decisions.
- `GET /admin/ai/requests` returns the complete matching request groups, with 25 groups per page and one lookahead. `offset` counts groups. The first request ID identifies the logical request for support. Server-generated trace IDs group subsequent unique reservation IDs without trusting client-supplied IDs across accounts. Provider exchanges record status, decision, time to headers, applicable bid and optional diagnostic hints. New InferHub traces include pricing mode and streaming state. An InferHub HTTP 422 trace also shows the effective output parameter and limit, streaming mode and any temperature, stream usage or structured output options sent. No prompts, completions, raw errors or keys are recorded. `GET /admin/ai/logs` remains available for legacy consumers.
- `GET /admin/ai/costs` groups matching ledger rows by `date`, `provider`, `model` or `feature` and access mode. Both endpoints accept UTC date filters `from` and `to` (inclusive), `q`, `model`, `provider`, `purpose`, `status` and `trace`. Do not sum distinct request counts across model groups. A single chain may have used several models. CSV pages reflect live records as fetched.

### Troubleshooting an InferHub test

Deploy API and Admin from the same revision. These changes reuse migration 18's catalog and exchange columns.

1. Go to **Providers → InferHub → Refresh models** to update the snapshot for this credential. This reads the catalog without sending a prompt. A successful catalog read does not verify inference. A catalog alias may depend on available upstreams.
2. In **Model Library**, select the exact ID and review the model settings. Managed InferHub requests honor lower input and output limits advertised for that ID. JARVIS uses the sole declared output parameter when the catalog lists exactly one supported option, omits temperature if explicitly unsupported and blocks known non-text output before reserving funds. Missing metadata leaves saved options in effect. This does not replace model IDs or change saved settings.
3. **Test → Send prompt** executes a real request and may incur charges. InferHub probes respect **Streaming chat** and collect the stream into a single result. To compare with a plain streaming client, select **Standard · No bid**, enable **Streaming chat** and leave **Request stream usage** off. JARVIS keeps the output token limit and any separately configured generation parameters. For a failure, open **Execution trace**. A 422 can include an allowlisted field name from a structured validation error. If the provider omitted field details, compare the options sent with the provider log. Never paste a key or prompt into a support report. An HTTP 422 alone never triggers another bid, model or automatic retry. An explicit rate limit may include a wait time from the provider.
4. **Audit Logs** records test authorization as **Test started**, then records the outcome and links to the trace when available. Preflight errors can have no usage row. Earlier prompt audit successes confirm authorization only. Their outcome and any missing validation fields cannot be reconstructed from the old audit entry.
5. **Usage & Costs** separates pending reservations, held funds, estimates and provider-reported costs. A hold limits the JARVIS budget until reconciled. Check the provider's billing records before another paid attempt. An absent cost does not establish a zero charge.

### Chat timeouts

In **Model Library → Settings**, clear **Timeout (ms)** and select **Save settings** to use 60 seconds. Admin stores 60000 ms through the existing API and displays that duration as a blank field with a default hint when reopened. Other saved values remain unchanged until edited. Custom timeouts accept whole milliseconds from 250 to 120000. Model settings affect all routes using that model.

In **Model Routing → General Assistant → Generation & fallback rules**, clear **Route timeout (ms)** and select **Save route** to remove the route cap. Each step shows the shorter of its model and route limits. A configured route deadline is shared across attempts, so later steps may have less time left. Streaming text does not restart the timer. A provider can also time out earlier. Check Request Logs before retrying because an interrupted generation may incur charges.

### Chat failed after HTTP 200

Match **Request Logs → General Assistant** by request ID and time. A saved failed turn stays in history after settings change. Reading it again does not contact the provider. Check the model and pricing on the actual chat attempt. An individual model test bypasses route overrides. **Model Routing → General Assistant** shows the managed output limit, including lower route or InferHub catalog limits. **Use global** removes a feature override, including its custom fallbacks and settings.

New InferHub traces show the output parameter and limit sent on accepted requests and an allowlisted finish reason when present. Older records lack these details. Output token count alone cannot establish the reason for a failure.

| Error | What to check |
| --- | --- |
| `OUTPUT_LIMIT_REACHED` | The model reported `length` and returned no visible answer. Review the output limit in Model Library and the route. A higher limit may increase cost. |
| `EMPTY_PROVIDER_RESPONSE` | The reply ended without visible text. Token counts can include reasoning. Verify that the model supports text replies. |
| `INCOMPLETE_PROVIDER_STREAM` | The provider stream closed without `[DONE]`. Check the provider and any proxy. |
| `INVALID_PROVIDER_RESPONSE` | Review the request settings for incompatible response formats or usage outside the configured bounds. |

JARVIS accepts a complete `[DONE]` marker at clean EOF with or without a trailing blank line. A valid single JSON completion returned by InferHub to a streaming request is read from the same response. Neither path issues a second request. Reported charges survive an unsuccessful attempt. The server does not automatically retry or switch providers after acceptance. Prompts, answers and reasoning stay out of request diagnostics.

### Local verification

Use Node 24 and pnpm 11 as pinned by the workspace. Follow [database setup](DATABASE.md) with a local Compose connection and separate development secrets. Leave production connection variables unset. Run the following commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm db:up
pnpm --filter @jarvis/api db:migrate
pnpm typecheck
pnpm lint
pnpm test
pnpm build:api
JARVIS_ADMIN_API_ORIGIN=http://127.0.0.1:3102 pnpm build:admin
CHROMIUM_PATH=/usr/bin/chromium JARVIS_UI_SCREENSHOTS=/tmp/jarvis-ai pnpm test:interfaces --admin-only
```

The browser harness uses a disposable schema, a test owner, a deterministic provider and local ports 3102 and 8092. Run it with local servers stopped. For manual use start `pnpm dev:api` and `pnpm dev:admin` in separate terminals with the Admin test origin unset. Visit `http://127.0.0.1:8092/`. Follow [owner provisioning](ADMIN_CONSOLE.md) for a fresh local instance. No hosted API key is necessary for automated verification.
