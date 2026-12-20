# Topic Engine

The current mobile flow uses the canonical channels contract in [V1 Personalization](PERSONALIZATION.md). The nomination and Watchlist routes below document the legacy client flow and retained worker infrastructure.

Radar watchlists remain private and work with free text and source subscriptions. The shared catalog holds eligible public topics. A public topic can have equivalent names in different languages, multiple subscribers and multiple sources. Related terms remain search cues, while aliases denote an equivalent subject.

## Resolution and consent

1. Save the watchlist with its original label and priority. NFKC, lowercasing and collapsed whitespace produce the matching key. An already published exact name or alias can link locally with zero provider calls.
2. Unknown terms stay private until the user enables **Allow public source discovery** in Privacy and explicitly confirms the label is public for that watchlist. The setting is independent of personalization and Radar AI scoring. The application rejects common sensitive or credential-like syntax and checks the user's own identifiers and project titles locally. This is an eligibility heuristic. The affirmative public-label confirmation is a separate requirement.
3. A background job checks exact names and a shortlist of up to six public topics. It accepts an unambiguous abbreviation backed by the public catalog. A bounded shortlist can surface single-word transliterations through a consonant signature for review. Structured AI can classify plausible matches and may reference only supplied candidate IDs. Broader, narrower and related subjects stay distinct. Ambiguous matches, including model-only equivalence, require private user confirmation. That confirmation links the user's watchlist and does not publish an alias. Operators can register verified translations or aliases, including Indonesian and English names. Existing private watchlists are preserved without nomination or backfill.
4. Expansion uses an approved structured-output route with up to 12 keywords and six facets. Per-topic versioned results are reused. A missing or unusable route can leave canonical-name-only coverage. Retryable admission refusals defer the worker while private browsing continues.
5. The resolver and coverage worker use shared job keys, revision-aware expiring leases and fences. A subscriber must be active and opted in to initiate work. Each external dispatch checks current demand and the initiating account, and each write rechecks the relevant lease and consent. Deleting one subscription removes its own association. Public sources and cached public topic information are shared across accounts.

The per-account new-topic nomination cap counts distinct resolution requests first attributed to that account. It defaults to 20. A user who already follows a canonical topic can retain old equivalent labels as separate local watchlist entries. Only one enabled subscription can hold that canonical topic for the same owner.

New subscriptions reuse one coverage key per topic. Pending work and aged retries take priority over routine checks. Incomplete coverage is eligible again after two hours of continued demand. A scheduled pass refreshes settled search and feed checks while preserving uncertain requests and expansion work. Lease recovery and retries retain checkpoints. Search remains separately opt-in, provider-dependent and subject to per-account and application quotas.

## Endpoints

| Endpoint | Contract |
| --- | --- |
| `GET /topics?q=…` | Authenticated public suggestions with title, public description and confirmation ID. No subscriber data. |
| `GET /topics/watchlists/:id` | Owner-only resolution state, canonical name if linked, confirmation choices, source coverage and article availability. |
| `POST /topics/watchlists/:id/discover` | Owner-only request with `{ "publicLabel": "…", "confirmedPublic": true }`. Optional `choice` must correspond to a returned candidate. Returns 202 with queued state. |
| `PATCH /preferences` | `privacy.sourceDiscoveryConsent` defaults to false. |
| `GET /radar/watchlists/:id/articles` | Owner-only watchlist browsing using local article matching. Requires neither search credentials nor Radar AI consent. |

Use the same JARVIS migration metadata and account ownership as Radar. See [Database schema](DATABASE.md#phase-4c-topics-and-source-discovery).

## Reproducible records

`apps/api/test/phase-4c.test.cjs` uses local PostgreSQL and controlled HTML, RSS, Atom, AI and search fixtures. The names and domains below are fixture data, with identifiers shortened for readability.

| Shared topic row | Normalized identity | Alias rows | Mapping rows |
| --- | --- | --- | --- |
| A | `backend development` | `backend development`, `backend dev` | A → S1, A → S2 |
| B | `postgresql` | `postgresql` | B → S2 |
| C | `full stack dev` | `full stack dev` | C → S1, C → S2, C → S3 |

| Private watchlist | Owner | Saved label | Topic FK |
| --- | --- | --- | --- |
| W1 | U1 | Backend Development | A |
| W2 | U2 | Backend Dev | A |
| W3 | U3 | PostgreSQL | B |
| W4 | U4 | Full Stack Dev | C |

| Public source row | Feed endpoint |
| --- | --- |
| S1 Engineering Blog | `https://engineering.example.com/feed.xml` |
| S2 Database Blog | `https://db.example.com/rss.xml` |
| S3 Frontend Blog | `https://frontend.example.com/atom.xml` |

U1's coverage run finds S1 and S2. U2's distinct private subscription resolves to A and adds no search or expansion. U3 reuses S2 for B. U4 shares S1 and S2 with A and searches only the missing frontend facet. The poller imports the shared collection in three due source polls. U1 receives backend and database items, U2 dismisses the database item, U3 receives the PostgreSQL item, and U4 receives frontend alongside backend and database. The unrelated ski article from S1 does not qualify through the mapping. A separate fixture verifies Photography and Fotografi, and Gardening independently exercises publisher review.

## Mobile verification

Expo Web screenshots use a controlled local fixture with a seeded public photography source. [Dark mode](screenshots/phase-4c-dark.jpg) · [Light mode](screenshots/phase-4c-light.jpg)
