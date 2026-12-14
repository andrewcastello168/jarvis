# JARVIS V1 personalization

A profile helps JARVIS suggest interests. A follow connects an account to a canonical public topic, shown as a channel. Sources and articles are shared across subscribers. Radar ranking, briefings, notification preferences, and conversation context belong to the account.

## Onboarding and navigation

1. **Personal Profile** saves the name and optional occupation and industry through `PATCH /profile`. After saving, the mobile app requests recommendations and uses database results when inference is unavailable.
2. **Recommended Interests** shows professional recommendations, other catalog interests, search, and the selection count in one screen. Follow changes the draft. Continue applies the draft transactionally. Reconfirming selections updates only subscriptions created by the draft. Existing subscriptions retain their state.
3. **Your Channels** displays the selected names and their content readiness. Get Started records onboarding completion and returns to Home. Users can opt into daily briefings and complete setup with zero channels.

Home shows the daily briefing, important updates, and an Assistant shortcut. Assistant preserves chat, voice, history, and privacy-gated context. Radar has For You, Following, Explore, Saved, Latest, and Sources. For You ranks eligible followed-channel articles. Following and You → My Interests share the same list and follow settings. You also contains the profile, Memory, connected apps, notifications, briefing preferences, and settings.

Lapse retains its existing optional mock integration. The first production beta uses `JARVIS_LAPSE_MODE=disabled`.

## Recommendations and validation

The server normalizes known equivalent professional terms and ranks stored public topic descriptions and identities with indexed lexical search. An initial catalog of 30 topics supplies common subjects and aliases. Catalog membership and update availability are independent. The target defaults to ten professional recommendations. General interests remain available alongside that list.

The API supplements a thin relevant list through the shared AI Engine only when the account grants interest-processing consent and a compatible route is enabled. The request contains eligible normalized professional terms and a bounded shortlist. Structured results may reference shortlist IDs or suggest public names. The server validates IDs, resolves names before display, and discards unsafe or duplicate labels. Draft recommendations create no topics or subscriptions. Topic creation requires explicit selection.

The shared cache uses a versioned hash of eligible role, industry, target, and configured model. Successful full lists default to 168 hours. Reads revalidate catalog IDs and candidate names. An expiring PostgreSQL lease serializes concurrent equivalent misses. Incomplete or failed calls receive a short retry cooldown and use database results in the interim. The cache stores recommendation data alone. It contains no user IDs, contact details, selections, or unrecognized free-text role data. Changing a profile changes the recommendation context while preserving its subscriptions.

Search uses the canonical catalog and aliases. It sends no provider requests. Explicit Add first applies rate and privacy checks and resolves exact names, verified aliases, and a unique compact spelling. A locally recognized public subject can be selected directly. Eligible unfamiliar labels can use structured validation with consent. The validator retrieves bounded nearby catalog candidates. A model-suggested equivalent outside a corroborated spelling match is offered as a clarification. Ambiguous terms request clarification and private or unclear terms remain unregistered. Owner-bound signed selections expire after one day. The server checks the selection before following. Local privacy checks cover obvious personal details and prompt instructions. Equivalent spellings of common aliases resolve to the same topic. Specific topics such as Network Security and Cybersecurity keep separate identities.

## Public discovery and private delivery

`jarvis_watchlists.topic_id` is the existing physical storage for canonical subscriptions. Channel readers use only enabled rows with a topic ID. A unique active user/topic index protects concurrent acquisition. Explicit follow applies the existing global topic identity lock, then creates or reuses a topic, writes the user subscription, and registers at most one coverage job in the same transaction. Unfollowing disables the account's row. It leaves the public topic, sources, archived history, and other subscribers intact.

Existing ready channels reuse eligible articles. A missing channel can queue coverage. The existing Topic Engine claims work only while an enabled subscriber grants source-discovery consent. It reuses compatible sources before making any optional Brave Search request. Source registry validation, host and URL restrictions, review, RSS/Atom parsing, lease fencing, backoff, and quota controls remain in the existing workers. Shared charge attribution uses the initiating eligible subscriber when available and otherwise a consenting subscriber with active demand for that same public topic. Both shared app limits and existing subscriber limits apply. Account revocation fences that account's work. Nothing here increases production quotas.

One source can cover several topics. The collector polls each source once per scheduled cycle. Topic-source mappings and article metadata provide reusable candidate lookup. Canonical article IDs deduplicate matches across subscriptions. The application reuses the stored attributed excerpt for briefing summaries. Relevance and freshness are evaluated against collected data. The eligible feed is ranked deterministically by default, including a preference for the account language.

Readiness appears as **Updates available** when matching eligible articles exist, **Preparing your updates** while an authorized coverage job waits or runs, and **No updates available yet** otherwise. Failed or exhausted discovery preserves the subscription. New or renewed demand can requeue expired failed coverage within existing cooldown rules.

The existing proactive scheduler generates daily briefings at the configured local time, defaulting to 07:00. An opted-in user with ready channels can get an initial briefing during the bounded onboarding completion path. Queued work is recoverable by the existing worker. Notification preferences, consent, quiet hours, and push remain account-controlled.

## Authenticated routes

| Route | Behavior |
| --- | --- |
| `PATCH /profile` | Updates the existing profile. `industry` is optional and nullable. |
| `GET /channels/recommendations` | Reads profile recommendations and general catalog interests. |
| `POST /channels/recommendations` | May supplement with inference subject to consent, cache, and budgets. |
| `GET /channels/search?q=...` | Bounded database search. |
| `POST /channels/validate` | Validates an explicit custom public interest. |
| `GET /channels`, `GET /channels/:id` | Lists the caller's active channels and actual readiness. |
| `GET /channels/:id/articles` | Reads the caller's channel articles with bounded pagination. |
| `POST /channels` | Follows an existing `topicId` or a validated `candidate`. |
| `DELETE /channels/:id` | Unfollows the caller's channel. |
| `POST /channels/onboarding/selections` | Reconciles the owner's onboarding selections. |
| `POST /channels/onboarding/complete` | Completes onboarding idempotently. |

The earlier profile, interest, and watchlist routes remain for legacy clients. Accounts using the channel flow publish topics through the validated channels routes. Unresolved legacy nominations for those accounts are fenced from public discovery. Their private labels do not join the new public-interest flow. The migration reuses already-canonical subscriptions and copies eligible selections from the old explicit public interest picker without granting discovery permission. Manual interests, private watchlists, goal data, and memories remain stored.

## Verification and rollout

Cover different and equivalent roles, DB-first and AI supplementation, cache expiry and concurrent misses, alias reuse and distinct topics, custom validation, private input, unauthorized routes, concurrent follow and unfollow, failed discovery and lease recovery, shared article reuse, first briefings, empty onboarding, profile edits, legacy migration, repeated drafts, and operation with Lapse disabled.

1. Back up the JARVIS schema and rehearse the forward migration on a disposable copy. Verify existing canonical IDs, subscriptions, and offers by following a test channel.
2. Apply the reviewed additive migration through the migration role after approval. Apply the runtime grants in the production runbook and verify the API role. Deploy the API before releasing its matching mobile build.
3. Register a small number of approved RSS/Atom feeds for selected popular channels. Check real articles and readiness after polling. Activate existing signed jobs following the production runbook. Keep Brave and paid inference disabled while testing the local flow.
4. Test signup, opt-ins, back navigation, Explore, following and unfollowing, shared channel articles between two accounts, briefing delivery, and saved articles. Verify the device build before promoting it.
5. For a rollback, restore the last compatible application deployment and retain the schema history. Use a reviewed schema backup and restoration procedure if data must be rolled back.

Deployment procedures and live-provider prerequisites are in the [production runbook](PRODUCTION_V1.md).
