# Discovery Engine

The current mobile channel flow is documented in [V1 Personalization](PERSONALIZATION.md). RSS and Atom collection continue to share the same source registry, article IDs, and poller.

Phase 4A adds a public source catalog, article collector, and polling health. A source is polled once for all accounts. The collector never reads profiles, memories, or other account data. Discovery makes zero AI requests and writes zero usage charges.

## Get news into Radar from Admin

Use the existing migrated JARVIS database and API credentials. For local operation, stop the old API, then run these in separate terminals from the repository root.

```sh
pnpm dev:news
pnpm dev:admin
```

`dev:news` starts the API and the existing discovery, topic, ranking and proactive workers in one process. It replaces `dev:api` for this session. It uses the same database, secrets, user preferences and switches in **Background Jobs**. It disables any legacy mock modes for this process. It leaves environment files unchanged. It can process existing queues on the configured database, including notifications, normal retention and any authorized paid AI or search operations. A local process must stay running. For production use the [signed Cron setup](PRODUCTION_V1.md).

1. Follow Artificial Intelligence, Cloud Computing, Software Engineering or Technology. On the next **Source discovery** run, the worker checks existing and new active subscriptions to these master channels with no mapping. It uses fixed public feed URLs from the shared publisher list. No search key, personal query or AI call is needed for this step. Explicit discovery opt-outs and private legacy labels do not trigger it. Paused topics and existing associations, including rejected links and paused sources, are left alone.
2. Check **Background Jobs → Execution history** or use **Source discovery → Run now** to advance the first check. New feeds import eligible articles immediately and then use normal polling. If validation fails or returns no usable items the worker tries another publisher. If neither works, check for a partial run and try again on the next cycle. Review publisher terms before enabling collection. For manual control use **Topics & Sources → Set up feeds → Connect selected**. A successful poll can still have zero articles in Radar’s seven-day window.
3. For other publishers use **Sources → Add source** with the final public HTTPS address. Mark a whole feed only for a single-subject channel. Mixed feeds still require article relevance. To change that choice, submit the same endpoint and topic with the desired checkbox setting. Active sources are reused across accounts and topics. A paused source must be explicitly resumed.
4. Refresh **Radar → For You** with personalization on. Subscribed channels can read eligible articles on an empty first visit. Scheduled ranking refreshes existing rankings. Check **Background Jobs → Automatic checks** for successful work. **Sync** queues a poll and respects worker leases and host cooldowns.
5. With daily briefings enabled, use **Get briefing now** after articles are available. Briefings use recent eligible stories from the last three days, apply account limits and may use a factual digest. Push delivery needs a registered device and a configured provider. [Lapse authorization](LAPSE_INTEGRATION.md) is separate from RSS.

Admin registration commits the initial poll and deduplicated items from the validation response together. Repeat registration reuses the existing poll schedule and history. A following count measures demand. A pending discovery job can wait for a worker, consent or an external search provider. Manually approved RSS feeds require no external search key.

## Local CLI operation

Run the JARVIS Compose database and migrate before using Discovery. No feeds are installed by default. CLI registration fetches and parses the feed through the restricted HTTP client. It stores the validated destination and makes the source due. A source stays “Awaiting first update” until a successful polling cycle. Fields such as name, topics, polling interval, language, publisher website, and permitted full-content storage are operator configuration.

From the repository root, run these with local PostgreSQL. Use an absolute registration path because the script executes from the API workspace.

```sh
pnpm db:up
pnpm --filter @jarvis/api db:migrate
pnpm --filter @jarvis/api discovery register "$(pwd)/docs/discovery-sources.example.json"
pnpm --filter @jarvis/api discovery list
pnpm --filter @jarvis/api discovery poll
```

The [example registry](discovery-sources.example.json) contains candidate science, sports, photography, and economics feeds. Review publisher terms and select the entries you may collect. Each successful entry is registered independently. A failed entry leaves no source behind and returns a nonzero status for the command. Use a publisher’s final HTTPS endpoint when a feed redirects across hosts. Standard tests use fixtures.

| Command after `pnpm --filter @jarvis/api discovery` | Behavior |
| --- | --- |
| `register /absolute/file.json` | Validate and register one JSON object or up to 20 entries. Optional `connector` pins `rss` or `atom`. |
| `list` | Show the registry and source health. |
| `enable UUID`, `disable UUID` | Set source status. Disabling also revokes the active lease. |
| `interval UUID SECONDS` | Set the interval from 60 to 86,400 seconds and reschedule the source. |
| `poll` | Process one bounded batch of due sources. |
| `poll UUID` | Manually select an active source regardless of its schedule. Existing leases and host cooldown still apply. |
| `health UUID`, `logs UUID` | Show one source’s health and up to 30 recent sanitized attempts. |

For example, run these after finding a source UUID. Use a delay longer than the configured host gap.

```sh
SOURCE_ID='00000000-0000-4000-8000-000000000000' # Replace with the registered source UUID.
pnpm --filter @jarvis/api discovery poll "$SOURCE_ID"
sleep 4
pnpm --filter @jarvis/api discovery poll "$SOURCE_ID"
pnpm --filter @jarvis/api discovery logs "$SOURCE_ID"
```

In the RSS test fixture, the first HTTP 200 reports three items, two inserts, and one skipped item with no safe URL. Repeating the same HTTP 200 reports three items, zero inserts, two duplicates, and one skipped item. A server that returns 304 yields zero writes and a successful update with its previous validators still intact. The integration suite checks both paths.

## Connectors and storage

A `SourceConnector` identifies one format and normalizes a response into shared feed and article fields. RSS 2.0 and Atom connectors use the namespace-aware Saxes XML parser. Malformed optional values are omitted. Items require a usable title and HTTPS link. Image metadata is collected when the feed provides it. The backend and app make no image requests. The optional full-text field is plain text from an inline feed entry and defaults to off. Set `allowFullContent` only where redistribution is permitted. Publishers’ linked article pages are never fetched.

The schema uses only `jarvis_sources`, `jarvis_articles`, and `jarvis_polling_logs`. The first committed article row keeps a primary publisher reference. Cross-feed URL matches add secondary attributions. A short serialized transaction uses canonical links and source-scoped external IDs as identity keys. An additional source-scoped fingerprint can match exact strong content where author, publication timestamp, same hostname, and an excerpt of at least 160 characters agree. Titles alone are insufficient. Unambiguous alternate identities are kept as bounded digests. An item whose known identities disagree is skipped and counted. A canonical HTTPS URL and the primary external ID have database uniqueness constraints. See [Database](DATABASE.md).

An explicitly supported API connector can be added using a named adapter, its own parser and strictly allowed requests, and a schema migration to add its type. A database URL alone cannot select or invoke arbitrary API behavior.

## Polling and retention

A claim transaction takes a short advisory lock, selects due active rows with `FOR UPDATE SKIP LOCKED`, and writes a lease, fencing token, and running log. Across scheduler instances, it admits at most one active poll against a hostname and enforces a start gap between polling attempts. An upstream Retry-After also pauses sibling sources on that hostname. It starts only as many leases as it can immediately process. External HTTP and parsing happen outside transactions. A short completion transaction checks the owner, token, source status, and lease deadline before updating articles or health. An expired lease closes its old log when another worker claims the source. A stale result is discarded.

The timeout covers DNS, connection, response, and same-host redirects. Conditional request headers travel only to that host. An accepted 200 updates validators only after successful parsing and persistence. A 304 advances the source schedule without reprocessing articles. Failure leaves existing validators and last success intact. The next attempt is scheduled with capped exponential delay and jitter, respecting valid `Retry-After` for up to 24 hours. Failures are isolated by source. Shutdown cancels requests and waits for the cycle to settle.

The hosted daily cleanup removes up to 1,000 completed logs older than seven days. Local cycles can expire logs on the same default window. The V1 cleanup applies seven-day article retention and honors active references. Registered sources remain in the catalog. Pausing a source leaves its collected articles available. The read API omits internal endpoints, lease information, validators, and error details.

## Security and configuration

Outbound fetching accepts HTTPS on port 443 for named hosts. It rejects URL credentials and common secret query keys, private/reserved addresses, unsafely mixed DNS answers, and cross-host redirects. The HTTPS connection uses the validated IP while preserving certificate verification for the original hostname and checks the connected peer. Every same-host redirect gets fresh DNS validation. The collector requests identity encoding and refuses compressed bodies. Header size, payload bytes, XML depth, element count, attribute count, and entries per response are capped. DTDs and entity expansion are disabled. Feed HTML is converted to bounded text and stripped of executable markup. The app renders text and offers an explicit link to the HTTPS publisher.

| Variable | Default |
| --- | --- |
| `JARVIS_DISCOVERY_SCHEDULER` | `false`. Enable the in-process scheduler explicitly for local development. |
| `JARVIS_DISCOVERY_TICK_MS` | `10000` between local ticks. |
| `JARVIS_DISCOVERY_BATCH_SIZE` | `8` sources per cycle. Maximum 20. |
| `JARVIS_DISCOVERY_CONCURRENCY` | `3` concurrent sources. Maximum 8. |
| `JARVIS_DISCOVERY_TIMEOUT_MS` | `6500` per feed. Maximum 20,000. |
| `JARVIS_DISCOVERY_MAX_BYTES` | `786432` per response. Maximum 2 MiB. |
| `JARVIS_DISCOVERY_HOST_GAP_MS` | `3000` between polling starts on the same hostname. |
| `JARVIS_DISCOVERY_LOG_DAYS` | `14` days for completed operational logs. |

In hosted mode Supabase Cron signs requests to `POST /internal/jobs/discovery` for one bounded collection pass. Follow the [V1 deployment guide](PRODUCTION_V1.md) to configure the service credential and leave the local interval disabled.

## Authenticated read API

- `GET /discovery/sources?limit=24&offset=0` returns names, classifications, public websites, availability, and the last successful update.
- `GET /discovery/articles?limit=24&offset=0&sourceId=UUID` returns the latest shared articles, newest publication first with collection time as the fallback. The source filter includes secondary attribution.
- `GET /discovery/articles/UUID` adds permitted content and language. Publisher links and attribution are presented separately from article text.

The Radar Latest view shows a shared, unranked collection. Sources shows real registry status. The Phase 4B Radar layer owns the private For You, Watchlist, and Saved collections.

## Verification

The automated suite uses deterministic RSS, Atom, and transport fixtures with an isolated local PostgreSQL schema. It checks migrations in both directions, duplicate and conditional polling, lease recovery, and zero AI requests and usage rows. Chromium exercised the exported web app across both themes at 320, 390, and 430 px. The captures use test feeds. Live validation could not establish a connection to the example publishers from the development environment. [Dark browser captures](screenshots/phase-4a-dark.jpg) · [Light browser captures](screenshots/phase-4a-light.jpg)

## Personalized Radar boundary

Phase 4B uses shared article IDs, topics, timestamps, and sanitized text for indexed candidate selection. It maintains its own private tables and does not change polling behavior. Automatic Source Discovery belongs to Phase 4C. [Radar Engine](RADAR_ENGINE.md)

## Automatic registry admission

The Phase 4C worker can reuse this registry, stage a validated feed for operator review, or register an eligible feed when its hostname is approved by operator policy. It shares per-host leases with the poller and uses the same parser and source registration persistence. Its search and AI steps are independent from collector cycles. [Source Discovery](SOURCE_DISCOVERY.md)

## Production V1

V1 defaults new feeds to an hourly interval. Verified corrections from the primary publisher update shared article metadata. Supabase Cron drives bounded polling and daily reference-safe retention. [Production operation](PRODUCTION_V1.md)
