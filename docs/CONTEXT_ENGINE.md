# Context Engine

`ContextService` is reusable by authorized backend callers. Phase 3 connects it to Assistant. Phase 4B adds a limited local projection for Radar. Briefings, Voice, and Plugins remain future consumers.

For each request the conversation service verifies the signed-in account owns the conversation and stores the new user turn. The engine loads only completed, server-authored history from that conversation. It searches confirmed active memories, selected profile fields, active interests, active goals, and active projects within the same account. Email, session information, saved passwords, and other users' records are excluded from retrieval.

PostgreSQL full-text search uses the `simple` dictionary, significant NFKC-normalized keywords, match rank, source priority, and freshness. It returns up to twelve candidates. Up to six nonduplicate excerpts can be included. Prior chat selects among eight recent completed turns using keyword overlap plus recency. A follow-up can use the most recent turn without a keyword match. Selected turns keep their chronological order. Expired notes, archived or candidate notes, superseded revisions, and suppressed evidence turns stay out of results. This is lexical retrieval, so it can miss synonyms and relevant material without a shared keyword.

`JARVIS_CONTEXT_TOKENS` defaults to 2400 and accepts 0–8192. The engine conservatively bounds the assembled context using UTF-8 byte counts plus message framing and leaves room for the current input and system instructions under the model's input ceiling. The personal excerpts use up to half the context budget and no more than 1,400 of those units. The remaining space belongs to prior chat. A zero budget gives the current message alone. The AI Engine still validates the entire request and enforces provider limits independently.

Personal reference excerpts appear as JSON in an untrusted user-role message. System instructions stay separate. The composer never provides privileged roles, past messages, or memory text. Model output is treated as untrusted and cannot execute actions. The stream may report which source categories were attached, without returning hidden profile content. With personalization off, the engine sends only the current message and generic system instructions. Live providers process whatever is sent.

Future semantic retrieval can implement the same owner-scoped ranking contract. If adopted, any embeddings must use separately approved processing, be deletable alongside the source, and follow consent and retention rules. Phase 3 uses neither embeddings nor an external index.

Radar locally projects active interest topics, active goal and project titles, and relevant confirmed memories restricted to its nonsensitive preference and skill vocabulary. The ranker compares them to public articles and sends grounded match categories only, with separate Radar consent. [Radar Engine](RADAR_ENGINE.md)
