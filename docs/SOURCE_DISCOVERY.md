# Automatic Source Discovery

V1 channels use the existing coverage worker. Explicit following registers public demand and a single durable coverage job when needed. The worker requires active subscriber consent. See [V1 Personalization](PERSONALIZATION.md).

Topic discovery is a separate bounded worker. It starts with the public source registry, using source names, descriptions, topics and recent article samples. Coverage is tracked by expanded facets using grounded metadata tokens. A previously mapped source can serve many topics, and a source schedule belongs to the source row. Existing active entries are evaluated before search, and disabled entries stay disabled. Fresh coverage uses active sources with fewer than three consecutive failures and a successful poll within 30 days or an initial poll still pending.

When coverage is missing, the worker sends the public topic name and one approved facet per query to the configured search API. It retains up to five hits per query and inspects at most ten candidate URLs per run. Search hits can point directly to a feed. Other hits are reduced to the publisher homepage. Only advertised same-host RSS or Atom alternate links are considered, with two validation attempts per homepage. The HTTP client and parser use the existing HTTPS, public DNS pinning, TLS verification, timeout, same-host redirect and XML safety rules. Publisher HTML uses a non-executing streaming parser, capped at 256 KiB. The app checks evidence in parsed feed metadata and a bounded sample of feed entries.

A validated endpoint is deduplicated by its final normalized URL in the global registry. Automatic registration also recognizes durable feed IDs from the same publisher and connector. The collector continues deduplicating articles and preserving primary and secondary attributions. An exact hostname allowlist represents an operator decision covering a publisher's public-feed excerpt policy. Other eligible feeds need manual review before activation. Feed parsing uses excerpt mode and new automatic sources default to full-content collection disabled. Operator approval revalidates an endpoint with active consent and the same request controls. Neither search results nor model output grant collection rights.

## Search adapters and configuration

- `JARVIS_WEB_SEARCH_MODE=disabled` is the default. A missing Brave key also leaves search unavailable. Existing-source reuse and local topic browsing still work.
- `JARVIS_WEB_SEARCH_MODE=mock` supports deterministic in-process fixtures with no external requests. The default runtime mock returns no hits.
- `JARVIS_WEB_SEARCH_MODE=brave` requires server-only `JARVIS_BRAVE_SEARCH_KEY`. The adapter calls the fixed `GET https://api.search.brave.com/res/v1/web/search` endpoint using `X-Subscription-Token`, `q`, `count=5`, strict SafeSearch and spellcheck disabled. Only `web.results[].url` is consumed. Requests reject redirects. Use official pricing and review provider terms before enabling. The public pricing page lists Web Search at $5 per 1,000 requests at implementation time. [Official API reference](https://api-dashboard.search.brave.com/api-reference/web/search/get) · [Brave Search pricing](https://brave.com/search/api/)

| Configuration | Default and behavior |
| --- | --- |
| `JARVIS_TOPIC_SCHEDULER` / `JARVIS_TOPIC_TICK_MS` | Off / 15 seconds. Each tick claims a single due job. |
| `JARVIS_TOPIC_NEW_LIMIT` | 20 distinct first nominations per account. |
| `JARVIS_TOPIC_SEARCH_QUERIES` / `JARVIS_TOPIC_SOURCE_LIMIT` | Three queries per coverage revision run and six active mappings per topic by default. |
| `JARVIS_SEARCH_DAILY_LIMIT` / `JARVIS_SEARCH_ACCOUNT_LIMIT` | App 40 and account 8 reserved or dispatched search requests per UTC day. Set either to zero to block new reservations. |
| `JARVIS_TOPIC_TRUSTED_HOSTS` | Empty by default. Comma-separated exact publisher hostnames approved by the operator. |
| `JARVIS_AI_ROUTES_JSON` | Optional approved structured-output routes for `topic_resolution`, `topic_expansion` and `topic_source_relevance`. Uses existing model allowlist, usage, budgets and admission. |

AI admission and web search quotas attribute each shared request to its eligible initiating account and the application. Reused work adds zero usage to other subscribers. Expired or ambiguous paid calls retain their reservations and durable checkpoint IDs. They are not silently replayed. Search accounting stores no raw query or secret and keeps records for 30 days. Job history keeps the most recent 12 states. Job retries use bounded backoff, expiring leases and fencing. An operator can queue a new expansion revision after a one-day cooldown. Review entries and search URL checkpoints contain public endpoints only, so restrict these operational tables from clients and back them up as documented.

## Operator commands

```sh
pnpm --filter @jarvis/api topics run
pnpm --filter @jarvis/api topics run <topic-uuid>
pnpm --filter @jarvis/api topics catalog-add 'Photography'
pnpm --filter @jarvis/api topics alias <topic-uuid> 'Fotografi'
pnpm --filter @jarvis/api topics review <topic-uuid>
pnpm --filter @jarvis/api topics approve <topic-uuid> 'https://approved.example.org/feed.xml'
pnpm --filter @jarvis/api topics reexpand <topic-uuid>
```

Use the local opt-in scheduler or bounded operator command in development. In hosted mode [Supabase Cron](PRODUCTION_V1.md) signs requests only when eligible jobs are pending. Registering the SQL is a separate deployment step. Live Brave, live InferHub and real publisher eligibility require separate verification and approved credentials. [Topic lifecycle and fixture](TOPIC_ENGINE.md)

## Production V1

V1 attempts an immediate bounded pass with consent and continues durable eligible jobs through Supabase Cron. Existing shared coverage bypasses external discovery. [Production operation](PRODUCTION_V1.md)
