# JARVIS requirements

[V1 Personalization](PERSONALIZATION.md) defines current onboarding, channels, and navigation. This file records the requirements of the earlier implementation phases.

JARVIS is a personal intelligence companion for people with technical and nontechnical interests. Its long-term scope includes AI providers, memory and context, discovery, proactive briefings, voice, and independent integrations.

## Phase 1A

- Welcome introduces the brand and offers entry without an account. Login and registration validate form details locally. Onboarding captures a preferred name, broad interests, goals, and language.
- Home introduces the current day, an example briefing, article previews, an example insight, and integration status. Assistant and Voice Mode are available in one tap from Home.
- Radar exposes For You, Watchlist, Saved, and Sources. Sample stories explain why they appear, attribute source references, and support local feedback and bookmarks.
- Assistant demonstrates prompts, session history, a thinking state, and formatted example replies. Voice Mode demonstrates a staged conversation with mute, stop, transcript, and interruption controls.
- Personal manages the local profile, interests, goals, memories, projects, and timeline. Plugins shows Lapse, GitHub, and planned integrations with permissions and connection-state previews.
- Settings covers account, appearance, language, AI providers and models, voice, notifications, privacy, knowledge backup, and app information.

Accounts, live AI, feed collection, audio capture, notifications, backup export, and external integration connections are deferred. Phase 1A uses representative samples and local preferences. Language choice currently affects date formatting. The interface is authored in English.

## Phase 1B

- Register and sign in with independent JARVIS credentials. Restore a secure session, revoke the current device, or sign out every device.
- Protect private routes and authorize profile, interest, goal, and preference operations using the current authenticated user.
- Persist completed onboarding, preferred name, occupation, description, language, timezone, interests, goals, and settings. Use the account timezone and language for date formatting.
- Continue using the premium Phase 1A design. Keep live discovery, AI, memory extraction, voice, notification delivery, and external integrations for later phases.
- Verify authentication security and migration behavior against local PostgreSQL. Inspect the connected mobile screens in a browser. Native haptics and native secure storage need device verification.

## Phase 2

- Stream authenticated Assistant responses through the purpose-based AI Engine. Provide bounded session context, explicit cancellation, safe Markdown, and recoverable error states.
- Use an independently configured InferHub key and model allowlist. Keep request limits, budgets, token accounting, and duplicate protection on the server.
- Show approved models, personal usage, reported cost source, and remaining budget. Label simulated usage when using the mock.
- Keep profile details private unless explicitly typed into chat. Honor the personalization setting when including prior turns.
- Verify the full path locally with a deterministic mock and provider transport fixtures. Persistent conversations and memory, live Radar, briefing delivery, plugins, and voice remain future phases.


## Phase 3

- Resume account-owned conversations after restart. Search by title, rename, archive, or delete, and retry the latest unfinished generation explicitly.
- Use relevant owned history, profile fields, active interests, goals, projects, and confirmed memories within the configured context budget. Personalization off sends the current message alone.
- Keep automatic extraction and automatic confirmation off by default. With consent, review eligible user-authored evidence through the existing AI Engine. Save confirmed notes and manage corrections, provenance, archives, and deletion in Personal.
- Independently manage projects and transcript retention. Exclude deleted and superseded facts from memory retrieval and linked context. Keep destructive transcript cleanup user-initiated.
- Use local PostgreSQL and mock inference for verification. Live discovery, notification delivery, plugins, and voice remain separate phases.


## Phase 4A

- Poll operator-validated public RSS and Atom feeds once per source using bounded HTTP, source leases, conditional fetches, and backoff.
- Store plain-text article metadata in shared PostgreSQL tables with deduplication, attribution, and bounded polling logs. Ingestion makes zero AI calls.
- Show an authenticated, shared Latest collection and source status in Radar. For You, Watchlist, and Saved remain pending.
- Verify locally with deterministic fixtures, including polling recovery, URL and XML security, and the mobile reading flow.

## Phase 4B

- Personalize the public collection using bounded local candidates, optional consented AI batches, and labeled heuristic fallback.
- Keep subscriptions, feedback, and Saved private, and let users follow free-text topics with or without public sources.
- Enforce ranking leases, daily caps, idempotency and budget rules. Keep public ingestion independent.
- Preserve Latest and Sources while enabling For You, Watchlist and Saved. Automatic discovery remains Phase 4C.

## Phase 4C

- Preserve existing private watchlists and deterministic article browsing.
- Resolve public canonical topic identities and unambiguous aliases, cache keyword expansion and reuse mapped sources across subscribers.
- Require distinct discovery consent and per-watchlist public confirmation before nominating new topics.
- Use bounded, budgeted discovery through an independent search adapter, restricted feed validation and publisher approval policy.
- Surface truthful coverage states, protect ownership and retain one ordinary schedule per feed.

## Phase 5

- Persist daily briefings using local-time scheduling, private grounding and optional consented excerpt selection.
- Use completed Radar rankings for bounded, nonrepeating alerts and keep insights grounded in stored account data.
- Keep notifications in an authenticated inbox, independent of native Expo delivery.
- Require explicit account and deployment opt-in for push, protect device tokens and account switching, and distinguish provider acceptance from reading.

## Phase 6A

- Provide a trusted plugin registry, explicit mock connection, scoped reads, and immutable confirmation for every simulated mutation.
- Keep tool provenance attached to the conversation while isolating plugin text and records from provider prompts.
- Expire, revoke and fence pending execution and preserve sanitized audit history.
- Keep live Lapse integration unavailable pending an independently verified delegated Phase 6B API.

## Phase 7

- Foreground device recognition in English and Bahasa Indonesia, with review or optional automatic submission.
- The normal Assistant text stream, persistent voice conversations and existing context and memory controls.
- Automatic device speech playback with mute, interruption, selectable voices and optional sequential foreground listening.
- Typed and keyboard dictation fallback. No JARVIS audio ingestion or separate speech billing. Live Lapse remains postponed.

[Voice Mode](VOICE_ENGINE.md)
