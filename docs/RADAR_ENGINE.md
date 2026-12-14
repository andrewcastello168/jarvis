# Radar Engine

V1 Radar ranks eligible articles from canonical subscriptions and preserves Saved and feedback. Following and Explore replace the old Watchlist screen. The prior ranking and watchlist contracts below apply to legacy clients. See [V1 Personalization](PERSONALIZATION.md).

Phase 4B ranks the shared public article collection for each account. RSS and Atom ingestion still polls once per source with zero AI calls. Personalized rankings, subscriptions, votes, and bookmarks belong to the signed-in account.

## Local operation

Apply `pnpm --filter @jarvis/api db:migrate`. Collect public articles using the Phase 4A operator workflow or insert deterministic fixtures into an isolated local schema. Follow a topic or add a profile interest. Choose **Refresh recommendations** to queue one bounded ranking pass. The button does not call the model. An operator can run `pnpm --filter @jarvis/api radar rank` to rank one due account or `pnpm --filter @jarvis/api radar rank USER_UUID` to target an eligible account. The same daily limit and lease checks apply to both commands. Set `JARVIS_RADAR_SCHEDULER=true` to process due accounts automatically with the local API.

For local AI verification, set `JARVIS_AI_MODE=mock` and enable **Allow AI ranking for Radar** under Privacy in the account. The built-in mock includes a structured Radar route. If defining models explicitly, map `radar_scoring` to an approved model with structured output enabled. Production configuration would also require a server-side provider key, egress, and verified live limits. Standard tests require none of those.

| Setting | Default and range |
| --- | --- |
| `JARVIS_RADAR_SCHEDULER` | `false`. Turn on the local worker explicitly. |
| `JARVIS_RADAR_TICK_MS` | 15,000 ms. Each tick can process one due account. |
| `JARVIS_RADAR_INTERVAL_MINUTES` | 60 minutes between ordinary passes. Range 30–1440. |
| `JARVIS_RADAR_RUNS_PER_DAY` | 24 local claims per account per UTC day. Range 1–48. |
| `JARVIS_RADAR_MAX_CANDIDATES` | 16 shortlisted items per run. Range 1–32. |
| `JARVIS_RADAR_MAX_BATCHES` | Two model batches per run, each with up to four candidates. Range 1–4. |
| `JARVIS_RADAR_THRESHOLD` | 70 on the 0–100 ranking scale. Range 1–100. |

The threshold is a ranking heuristic. It does not estimate the probability that a story will be useful. UI labels distinguish AI-ranked, simulated AI, and local topic matches.

## Selection and scoring

The Context Engine gets bounded local signals from active interests, goal and project titles, and confirmed nonsensitive preference or skill memories that match its safe extraction vocabulary. Ranking adds enabled watchlist topics, attributed sources, and recent liked article topics. It normalizes Unicode with NFKC and omits Indonesian and English stopwords. A GIN-indexed PostgreSQL search checks recent titles, excerpts, exact topic metadata, and source attributions. SQL takes a bounded recent slice, then the service compares exact and partial lexical matches, priority, freshness, language, and feedback. The slice admits no articles older than seven days by publication or, when absent, collection date.

An exact interest, watchlist, or source match is **Direct**. Exact matches with goals, projects, eligible memories, or liked topics are **Related**. **Exploration** requires a partial lexical match, an enabled exploration setting, and an existing direct or related candidate. Exploration occupies at most one fifth of the configured shortlist and at most two entries. A feed without relevant candidates makes zero provider calls.

When AI scoring is allowed, private context stays on the JARVIS server. The provider receives public article IDs, short public title and excerpt snippets, and verified categories of local matches. It receives no raw personal titles, note bodies, topic names from private inputs, histories, or account identifiers. The structured response must include every candidate once, use its allowed recommendation type, and copy a server-approved explanation grounded in that candidate's actual matches. Unknown IDs, duplicates, invented evidence, and invalid scores cause the whole batch to fail validation.

## Leases, budgeting, and consent

Ranking holds a short database lease per account. Triggers on relevant account changes mark the account due and rotate its input revision. New accounts get an initial recent pass. An unchanged collection and context can skip repeat work. The refresh API coalesces requests within five minutes and respects the UTC daily limit. No transaction remains open during a provider call.

Before dispatch, a checkpoint stores a durable request UUID and hashes of the article, local context, model route, and policy. Rechecks cover ownership, unexpired leases, latest input revision, consent, and article versions before dispatch and again before persisting. The shared AI ledger takes reservations and applies budgets, rate limits, concurrency, and token accounting. Interactive Assistant traffic takes priority at admission. The in-process worker can yield to Assistant, while a different process may hold a slot until the eight-second deadline.

A known pre-admission denial may be deferred. A completed, rejected, or ambiguous attempt stays checkpointed and cannot be paid again for identical inputs. Checkpoints retain up to 6,000 attempts for the account and are pruned by the next claimed run after 21 days. Recommendations expire within seven days and never extend beyond the article's 14-day candidate window. A disabled provider or admission denial permits deterministic fallback. A still-valid AI recommendation survives fallback when its policy, context, and article version still match. Bookmarks have their own lifetime.

Personalization controls local projections and the feed. Radar AI consent is separate and defaults to off. Revoking it removes stored AI and mock recommendations. Disabling personalization hides and clears the feed, while manual topics, sources, public Latest, and Saved stay usable. Consent revocation cannot recall a request the external provider has already received.

## Feedback and private API

Likes improve ordering for the article and supply short-lived related topic cues. Dislikes reduce the individual article's ranking and can drop it below threshold. Dismissed stories stay excluded until explicitly restored. Removing a vote, bookmark, or dismissal is reversible through the same feedback endpoint. Feedback never edits interests or memories.

| Endpoint | Behavior |
| --- | --- |
| `GET /radar/feed` | Private For You page with grounded reason, ranking method, type, and seen state. |
| `GET /radar/status`, `POST /radar/refresh` | Read scheduler and ranking status or enqueue a bounded refresh. |
| `GET /radar/watchlists`, `POST /radar/watchlists` | List or follow one free-text topic or registered source. |
| `PATCH /radar/watchlists/:id`, `DELETE /radar/watchlists/:id` | Edit, pause, resume, adjust priority, or remove an owned subscription. |
| `GET /radar/watchlists/:id/articles` | Browse matching collected articles independently of AI. |
| `GET /radar/feedback/:id`, `PATCH /radar/feedback/:id` | Read or merge vote, bookmark and dismissal state for an article. Use `vote: null` to retract. |
| `PATCH /radar/seen/:id`, `GET /radar/saved` | Mark an owned recommendation seen or browse bookmarks independently of feed expiry. |

Lists that return articles accept `limit` and `offset`. Watchlist matching evaluates at most the 600 recent indexed hits per topic. Watchlists are capped at 40. All routes derive ownership from the access token.

## Example and production boundary

A developer following Software Engineering sees software testing and architecture articles. A photographer following Photography sees a story about morning light from the same shared collection. A skiing article with no match is omitted from both model batches. Repeating an unchanged ranking does not create new usage records for those candidates.

Supabase Cron uses `POST /internal/jobs/radar` for bounded local ranking and separately configured advanced ranking. The endpoint enforces database leases, daily caps, and its invocation deadline. Source discovery has independent consent, deduplication, and scheduling. See [V1 production operation](PRODUCTION_V1.md).

## Verification

The local PostgreSQL suite checked ranking and rollback, cross-account isolation, candidate filtering, malformed output, consent revocation, and AI admission controls. Unchanged fixture inputs produced no additional Radar ledger entries. Chromium exercised the exported app across 320, 390, and 430 px in both themes with one completed simulated Radar request and zero charged micros. Native device behavior and live InferHub processing remain unverified. [Dark browser captures](screenshots/phase-4b-dark.jpg) · [Light browser captures](screenshots/phase-4b-light.jpg)

## Shared topic signals

Canonical names and verified aliases represent direct watchlist matches. Expanded keywords add bounded related-topic matches. Mapped sources widen candidate lookup via primary and secondary attributions. An article from a mapped publisher still needs a lexical signal to qualify. Coverage, keyword and alias updates advance the existing Radar state for affected accounts. The provider continues to receive approved explanation labels and public article snippets. [Topic Engine](TOPIC_ENGINE.md)

## Production V1

V1 runs an hourly local ranking pass with zero inference. Optional advanced ranking uses a separate consent-gated daily allowance and preserves the evaluation cache. [Production operation](PRODUCTION_V1.md)
