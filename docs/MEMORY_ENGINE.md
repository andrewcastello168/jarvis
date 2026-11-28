# Memory Engine

Personal memory stores user-confirmed notes and optional suggestions. Profile, interests, goals, and projects remain authoritative in their own tables. Extraction never writes to those tables. Memory notes about those topics provide supplemental context. An automatic proposal whose topic already exists as an Interest is skipped.

## Controls and API

All routes require the account's access token. Ownership comes from that token. The same-owner foreign keys in PostgreSQL also bind a memory, its evidence, and the conversation that owns the evidence.

| Route | Behavior |
| --- | --- |
| `GET /memories` | List active, candidate, or archived notes. Filter by `q`, `kind`, `status`, and `offset`. Returns up to 40 items, a pending count, and whether more items exist. |
| `POST /memories` | Confirm a manual note. Accepts `kind`, `content`, optional identity `key`, and optional ISO `expiresAt`. |
| `GET /memories/:id` | Review the current note, available original user-message evidence, and up to 40 earlier revisions. |
| `PATCH /memories/:id` | Update content, kind, identity, or expiry. Accepts a separate `action` of `confirm`, `archive`, or `restore`. Confirm a candidate before editing it. |
| `DELETE /memories/:id` | Permanently clears the lineage's stored content and proof links and suppresses later automatic reintroduction. |
| `GET /projects`, `POST /projects` | List or create projects with title, summary, status, and optional calendar target date. |
| `PATCH /projects/:id`, `DELETE /projects/:id` | Edit or remove an owned project. Active projects can be retrieved as context. |
| `PATCH /preferences` | Independently set `privacy.personalization`, `automaticMemory`, `memoryAutoConfirm`, and `conversationRetentionDays`. |

Automatic extraction and automatic confirmation each default off. Enabling extraction specifically consents to sending eligible text to the configured AI provider for classification. Disabling personalization also pauses extraction. Disabling either switch preserves saved memories. There is no retroactive scan at opt-in.

## Extraction and evidence

A local filter accepts only an entire, explicit first-person preference or learning statement in a supported English grammar and curated vocabulary of nonsensitive skills, hobbies, and formatting preferences. Example: “I enjoy gardening.” Multi-topic messages, identifiers, sensitive subjects, unsupported phrasing, and assistant messages are ineligible. This deliberately trades recall for privacy. Use manual notes for other facts. Never include credentials or private identifiers in chat or memory notes.

After a chat response has been saved and its ledger reservation settled, the original user message can become a durable extraction task. The Phase 3 worker polls that narrow queue and leases at most one row per tick with `SKIP LOCKED`. It rechecks consent, age, and ownership before dispatch and again before applying the result. The request uses `memory_extraction`, the Phase 2 admission ledger, a separate request ID, a structured output schema, and an eight-second deadline. An admitted interactive chat blocks new extraction admission. The worker leaves an application slot free when possible and yields its local work to an incoming chat when they compete for a slot. A concurrent instance can still hold a slot until the short deadline. Capacity or rate denials before charging can be retried twice. Tasks live up to 24 hours. An abandoned lease becomes skipped, so the worker never automatically repeats an ambiguous provider call. Extraction failure leaves chat intact.

The provider's possible decisions are CREATE, UPDATE, MERGE, SKIP, and ARCHIVE. JARVIS verifies evidence by exact comparison with the locally matched span of an owned user message. It derives category, identity, and stored text locally. It rejects invented facts and suppresses deleted or superseded statements. CREATE can become active only when the preference is new, nonconflicting and nonsensitive, the account separately opted into auto-confirmation, and the classifier returns confidence of at least 0.95. Confidence is a review heuristic. Skill claims and conflicting statements go to review. UPDATE and MERGE can attach proof to a matching note, while different content is a proposal. An explicit “Forget that I prefer dark mode” can create an ARCHIVE proposal for a matching active note. The classifier receives a local relationship label without the existing note’s text. An explicit user's approval is required before it archives the active note.

## Lifecycle examples

1. **Repeated.** “I enjoy gardening” and the same sentence with punctuation normalize to the same fingerprint and add evidence to one memory. “I like gardening” merges with “I enjoy gardening” because the local vocabulary treats both as the same positive preference.
2. **Conflicting.** “I dislike gardening” for the same topic becomes a candidate. The previous confirmed preference still applies while the candidate is pending.
3. **Corrected.** Confirming the conflicting candidate supersedes the previous revision. Editing a confirmed note also creates a revision. The new confirmed content is preferred, and evidence for the superseded revision stays with its history. Linked original turns are omitted from future context when they support the old version.
4. **Deleted.** The service clears text across the lineage and removes provenance. Owner-scoped canonical and content hashes, with no raw wording, remain as suppression markers until account deletion. Earlier associated turns stay in the transcript but are not sent as retrieved context. An explicit new manual note can restore the subject under the user's direction.
5. **Conversation deleted.** The transcript and its proof links are deleted. Unconfirmed automatic proposals without surviving evidence are removed. Confirmed and archived memories remain independently manageable. An older restricted backup might still contain the record until expiry. Restore procedures must reapply account deletion requests before serving restored data.

Memory storage is capped at 5,000 rows per account including revisions and suppression markers. Optional expiry removes a note from retrieval at the supplied instant. Archive removes it from retrieval and prevents matching automatic duplicates from restoring it. There is no automatic destructive cleanup. Applications must define production backup expiry and a deletion replay process before hosting private data.
