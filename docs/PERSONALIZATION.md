# JARVIS V1 personalization

A profile helps JARVIS suggest interests. A follow connects an account to a canonical public topic, shown as a channel. Sources and articles are shared across subscribers. Radar ranking, briefings, notification preferences, and conversation context belong to the account.

## Onboarding and navigation

1. **Let's get to know you.** Pick working, student, self-employed, seeking opportunities, or other. A single optional detail field changes with that choice. Search waits 300 ms for a pause. PostgreSQL uses a reviewed dictionary of public names, aliases, token prefixes and trigram overlap. Unmatched text can stay on the profile. Other interests are optional ranking signals. External AI consent is managed in Settings → Privacy. Without prior permission the initial recommendations use the database.
2. **Make JARVIS yours.** Select chips, search the whole catalog, or validate a custom subject. Discover more replaces the visible suggestions. Earlier pages are cached in the screen and Your topics retains the independent selection across pages and steps. Changing the background invalidates the suggestions. Closing the app discards an unfinished draft.
3. **Stay one step ahead.** Configure daily briefing, local delivery time, time zone and independent push permission. Open Radar saves the profile, preferences and validated subscriptions in one transaction. Existing accounts skip onboarding. Choose at least one topic. Settings → Background and Settings → Daily briefing let the user edit later. The initial zone comes from the device and stays fixed once chosen. Legacy empty-body completion remains compatible.

Home shows the daily briefing, important updates, and an Assistant shortcut. Assistant preserves chat, voice, history, and privacy-gated context. Radar has For You, Following, Explore, Saved, Latest, and Sources. For You ranks eligible followed-channel articles. Following and You → My Interests share the same list and follow settings. You also contains the profile, Memory, connected apps, notifications, briefing preferences, and settings.

See the [Lapse contract](LAPSE_INTEGRATION.md) for the read-only OAuth client and upstream requirements. The first production beta uses `JARVIS_LAPSE_MODE=disabled`.

## Recommendations and validation

The server normalizes known equivalent professional terms and ranks stored public topic descriptions and identities with indexed lexical search. An initial catalog of 30 topics supplies common subjects and aliases. Catalog membership and update availability are independent. The target defaults to ten professional recommendations. General interests remain available alongside that list.

The batch API interleaves database rank with structured provider results when interest processing is allowed and a compatible provider is configured. Only recognized role terms, industry, status, page number and public shortlist data can reach the provider. Unrecognized background text stays local. The API checks returned IDs against the shortlist, resolves names and aliases, excludes previous pages, removes duplicates, and fills remaining slots from related categories and the public catalog. The last page can be shorter when eligible suggestions run out. The older empty-body endpoint supplements only a thin list.

The shared cache uses a versioned hash of eligible context, target, exclusions and model. Successful results default to 168 hours. Reads revalidate catalog IDs and candidate names. An expiring PostgreSQL lease serializes equivalent misses. Provider failure falls back to the database. The cache holds public suggestions. Signed offers are minted for the caller at read time. Browsing suggestions creates no subscriptions, topics or discovery work.

| API environment variable | Default | Scope |
| --- | --- | --- |
| `JARVIS_INTEREST_RECOMMENDATION_TARGET` | 10 | Suggestions per batch. |
| `JARVIS_INTEREST_AI_DAILY` | 5 | Recommendation reservations per account per UTC day in the existing AI ledger. Cached and database-only reads are free. |
| `JARVIS_FOLLOW_LIMIT` | 30 | Active canonical subscriptions per account. Existing follows survive a lower limit. The separate new-topic creation quota still applies. |
| `JARVIS_AUTO_BRIEFINGS_PER_DAY` | 1 | Automatic briefings per account per local date. Set to 0 to pause new automatic generation. The database enforces an upper bound of one. |

Search uses the canonical catalog and aliases. It sends no provider requests. Explicit Add first applies rate and privacy checks and resolves exact names, verified aliases, and a unique compact spelling. A locally recognized public subject can be selected directly. Eligible unfamiliar labels can use structured validation with consent. The validator retrieves bounded nearby catalog candidates. A model-suggested equivalent outside a corroborated spelling match is offered as a clarification. Ambiguous terms request clarification and private or unclear terms remain unregistered. Owner-bound signed selections expire after one day. The server checks the selection before following. Local privacy checks cover obvious personal details and prompt instructions. Equivalent spellings of common aliases resolve to the same topic. Specific topics such as Network Security and Cybersecurity keep separate identities.

## Public discovery and private delivery

`jarvis_watchlists.topic_id` is the existing physical storage for canonical subscriptions. Channel readers use only enabled rows with a topic ID. A unique active user/topic index protects concurrent acquisition. Explicit follow applies the existing global topic identity lock, then creates or reuses a topic, writes the user subscription, and registers at most one coverage job in the same transaction. Unfollowing disables the account's row. It leaves the public topic, sources, archived history, and other subscribers intact.

Following reuses eligible articles immediately. If there is no active ranked feed, For You uses the existing local ranking rules on recent, exact subscription matches at read time. Onboarding never polls sources or calls an external provider during completion. A missing channel can queue coverage. A mapped source uses its own shared polling schedule and backoff. The Topic Engine can match stored evidence locally for a public channel with no explicit opt-out. Only consenting subscribers qualify for external discovery. Private legacy watchlists cannot use this path. It reuses compatible sources before making any optional Brave Search request. Source registry validation, host and URL restrictions, review, RSS/Atom parsing, lease fencing, backoff, and quota controls remain in the existing workers. Shared charge attribution uses the initiating eligible subscriber when available and otherwise a consenting subscriber with active demand for that same public topic. Both shared app limits and existing subscriber limits apply. Account revocation fences that account's work. Nothing here increases production quotas.

One source can cover several topics. The collector polls each source once per scheduled cycle. Topic-source mappings and article metadata provide reusable candidate lookup. Canonical article IDs deduplicate matches across subscriptions. The application reuses the stored attributed excerpt for briefing summaries. Relevance and freshness are evaluated against collected data. The eligible feed is ranked deterministically by default, including a preference for the account language.

Readiness appears as **Updates available** when matching eligible articles exist, **Preparing your updates** while an authorized coverage job waits or runs, or a mapped source is collecting, and **No updates available yet** otherwise. Failed or exhausted discovery preserves the subscription. New or renewed demand can requeue expired failed coverage within existing cooldown rules.

Briefing selection combines recent channel matches and eligible ranked articles. It removes duplicate IDs, URLs and closely overlapping headlines. Each item links to its publisher. An empty day produces a quiet history entry. The app can suppress quiet notifications. The [Proactive Engine](PROACTIVE_ENGINE.md) uses the saved local time and IANA zone, with 07:00 as the installation default. The older empty-body completion route retains its bounded first briefing for opted-in users.

## Authenticated routes

| Route | Behavior |
| --- | --- |
| `GET /profile/backgrounds?q=...` | Up to six public occupation or study labels. |
| `GET /profile/timezones` | Searchable IANA zones and supported links, including UTC. |
| `PATCH /profile` | Also accepts `occupationStatus` and `timezoneAuto`. Foreground sync uses `deviceSync: true` with a zone and preserves a fixed selection. |
| `PATCH /preferences` | Saves `notifications.briefingTime` as local HH:MM alongside separate `briefing` and `push` flags. |
| `GET /channels/recommendations` | Reads profile recommendations and general catalog interests. |
| `POST /channels/recommendations` | Send `batch: true`, `occupationStatus`, `occupation` and `exclude` (up to 240 previous names). Returns `recommended`, `hasMore` and `followLimit`. |
| `GET /channels/search?q=...` | Bounded database search. |
| `POST /channels/validate` | Validates an explicit custom public interest. |
| `GET /channels`, `GET /channels/:id` | Lists the caller's active channels and actual readiness. |
| `GET /channels/:id/articles` | Reads the caller's channel articles with bounded pagination. |
| `POST /channels` | Follows an existing `topicId` or a validated `candidate`. |
| `DELETE /channels/:id` | Unfollows the caller's channel. |
| `POST /channels/onboarding/selections` | Legacy clients can reconcile their draft. Current clients keep it in memory. |
| `POST /channels/onboarding/complete` | Accepts the draft below and returns profile fields plus `preferences`. Safe to replay. Empty bodies retain the legacy contract. |

Example completion with no topics selected

```json
{
  "occupationStatus": "student",
  "occupation": "Computer Science",
  "timezone": "America/Toronto",
  "timezoneAuto": false,
  "briefing": true,
  "briefingTime": "07:00",
  "push": false,
  "sourceDiscoveryConsent": false,
  "selections": []
}
```

Use one `topicId` or signed `candidate` per selection. The status values are `working`, `student`, `self_employed`, `seeking` and `other`.

The earlier profile, interest, and watchlist routes remain for legacy clients. Accounts using the channel flow publish topics through the validated channels routes. Unresolved legacy nominations for those accounts are fenced from public discovery. Their private labels do not join the new public-interest flow. The migration reuses already-canonical subscriptions and copies eligible selections from the old explicit public interest picker without granting discovery permission. Manual interests, private watchlists, goal data, and memories remain stored.

## Management and delivery

The [Admin Console](ADMIN_CONSOLE.md) can override the initial recommendation, AI request, follow and daily briefing limits in the shared system configuration. The API checks its version on each authorized request and each scheduled job. Personal delivery times retain their exact HH:MM values. Supabase Cron must check each minute. See [the production runbook](PRODUCTION_V1.md) for deployment verification.

## Verification and rollout

Cover different and equivalent roles, DB-first and AI supplementation, cache expiry and concurrent misses, alias reuse and distinct topics, custom validation, private input, unauthorized routes, concurrent follow and unfollow, failed discovery and lease recovery, shared article reuse, first briefings, empty onboarding, profile edits, legacy migration, repeated drafts, and operation with Lapse disabled.

1. Back up the JARVIS schema and rehearse the forward migration on a disposable copy. Verify existing canonical IDs, subscriptions, and offers by following a test channel.
2. Apply the reviewed additive migration through the migration role after approval. Apply the runtime grants in the production runbook and verify the API role. Deploy the API before releasing its matching mobile build.
3. Register a small number of approved RSS/Atom feeds for selected popular channels. Check real articles and readiness after polling. Activate existing signed jobs following the production runbook. Keep Brave and paid inference disabled while testing the local flow.
4. Test signup, opt-ins, back navigation, Explore, following and unfollowing, shared channel articles between two accounts, briefing delivery, and saved articles. Verify the device build before promoting it.
5. For a rollback, restore the last compatible application deployment and retain the schema history. Use a reviewed schema backup and restoration procedure if data must be rolled back.

Deployment procedures and live-provider prerequisites are in the [production runbook](PRODUCTION_V1.md).
