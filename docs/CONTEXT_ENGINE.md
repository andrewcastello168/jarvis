# Context Engine

`ContextService` is reusable by authorized backend callers. Phase 3 connects it to Assistant. Phase 4B adds a limited local projection for Radar. Proactive briefings reuse the local projection. Phase 6A adds a separate, grant-gated local plugin briefing projection.

For each request the conversation service verifies the signed-in account owns the conversation and stores the new user turn. The engine loads only completed, server-authored history from that conversation. It searches confirmed active memories, selected profile fields, active interests, active goals, and active projects within the same account. Email, session information, saved passwords, and other users' records are excluded from retrieval.

PostgreSQL full-text search uses the `simple` dictionary, significant NFKC-normalized keywords, match rank, source priority, and freshness. It returns up to twelve candidates. Up to six nonduplicate excerpts can be included. Prior chat selects among eight recent completed turns using keyword overlap plus recency. A follow-up can use the most recent turn without a keyword match. Selected turns keep their chronological order. Expired notes, archived or candidate notes, superseded revisions, and suppressed evidence turns stay out of results. This is lexical retrieval, so it can miss synonyms and relevant material without a shared keyword.

`JARVIS_CONTEXT_TOKENS` defaults to 2400 and accepts 0–8192. The engine conservatively bounds the assembled context using UTF-8 byte counts plus message framing and leaves room for the current input and system instructions under the model's input ceiling. Ordinary personal excerpts use up to half the context budget and no more than 1,400 of those units. The remaining space belongs to prior chat. A zero budget gives the current message alone. The AI Engine still validates the entire request and enforces provider limits independently.

Personal reference excerpts appear as JSON in an untrusted user-role message. System instructions stay separate. The composer never provides privileged roles, past messages, or memory text. Model output is treated as untrusted and cannot execute actions. The stream may report which source categories were attached, without returning hidden profile content. With personalization off, the engine sends only the current message and generic system instructions. Live providers process whatever is sent.

Future semantic retrieval can implement the same owner-scoped ranking contract. If adopted, any embeddings must use separately approved processing, be deletable alongside the source, and follow consent and retention rules. Phase 3 uses neither embeddings nor an external index.

Radar locally projects active interest topics, active goal and project titles, and relevant confirmed memories restricted to its nonsensitive preference and skill vocabulary. The ranker compares them to public articles and sends grounded match categories only, with separate Radar consent. [Radar Engine](RADAR_ENGINE.md)

## Local plugin context

The Phase 6A adapter contributes at most three verified upcoming expirations to an ordinary briefing when the owner grants both read and briefing scope and enables personalization. A direct plugin turn and its result are stored as local tool activity and omitted from conversation history sent to models. Disabling access prevents future use and hides stored sealed results. [Plugin Engine](PLUGIN_ENGINE.md)

## V1 Assistant personalization

Assistant also matches active watchlist topics and canonical names. A question about the user’s role, career or skills can retrieve the occupation field. When the user explicitly asks for their Radar or its highlights, the server can include up to two matching titles, publisher names, short public excerpts and links from their own qualified, unexpired feed. Dismissed or disliked stories and recommendations whose AI consent was withdrawn are excluded. The same context budget and personalization opt-out apply. Provider dispatch reuses the normal Assistant turn. Opening Assistant or displaying suggested prompts does not call a model.

## Direct questions about interests and Following

When personalization is on, direct questions in Indonesian or English such as “hobi saya apa dan saya follow apa aja” and “what topics do I follow on Radar?” use the signed-in user's records. The lookup needs no topic keywords. It reads enabled canonical Radar subscriptions even before a channel has any sources or articles. It excludes private legacy labels. An interests question can use profile interests from onboarding or Edit Profile and active interest records. With Personal memory enabled it can also include up to three recent, confirmed, unexpired interest or hobby notes. Automatic suggestions have their own opt-in. Following a topic does not create a memory or establish a hobby.

These lookups skip old chat replies and the article feed. They can use the space otherwise allocated to history, up to 1,400 units within the configured budget and model limit. Labels distinguish empty collections and lists shortened to fit. The stream reports the categories included in the request. A provider still generates the answer. No extra completion is used for intent matching. Regular keyword retrieval also checks profile interests.
