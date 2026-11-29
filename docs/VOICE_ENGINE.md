# Voice Engine

Voice Mode uses a foreground, turn-based flow. Start the microphone, stop to submit the recording for recognition, correct the transcript, and send it to Assistant. Text streams through the same authenticated NDJSON endpoint as typed conversations. Play the completed reply through the device or browser speech engine. The microphone is off during transcription, generation, and playback.

## Recording and playback

- iOS and Android record mono AAC in M4A using `expo-audio` for Expo SDK 58. Native files are created in cache and deleted when read or cancelled. A later Voice Mode launch removes abandoned JARVIS voice files older than 20 minutes after a process kill.
- Web uses the browser's foreground microphone and MediaRecorder APIs on a secure context or loopback. It selects supported WebM/Opus or MP4. AudioContext metering and native recorder metering drive the listening waveform. Web media tracks and the meter are released when stopped or cancelled.
- Only a tap requests microphone permission. Denial and missing hardware are handled separately. A turn stops before the 60-second server limit. Leaving the screen, app backgrounding, a device recording interruption, logout, or network loss stops active work. The client fences old callbacks. A Voice Mode session is limited to 15 minutes, and reopening restores the last active voice conversation.
- The `TextToSpeechProvider` interface uses `expo-speech` on iOS and Android, and the browser’s Speech Synthesis API on web. Available English or Indonesian voices come from the platform. A user can select a supported voice, rate, and mute. Playback is deliberate and interruptible. The app strips Markdown code, links, and identifiers, speaks at most 900 characters for at most 60 seconds, and excludes all private plugin turns. A device engine can use a network service. Installed language voices and iOS silent-mode behavior vary by device.
- External recognition and Assistant inference are separate. Voice settings opt-in governs sending audio to OpenAI. Assistant's configured text provider still governs sent transcripts. Text retention and memory extraction stay under the existing conversation and memory settings. Hiding the voice transcript only changes the display.

[Expo Audio SDK 58](https://docs.expo.dev/versions/v58.0.0/sdk/audio/) · [Expo Speech SDK 58](https://docs.expo.dev/versions/v58.0.0/sdk/speech/)

## Speech recognition and configuration

Use a maintained FFmpeg build with WAV, Matroska/WebM, M4A, AAC, Opus and the `fd` protocol installed on the API host. The decoder verifies each recording's actual container and audio stream, limits decoded audio to 16 kHz mono PCM, and rejects silence, malformed files, recordings under half a second, and decoded audio over 60 seconds. The decoder runs without shell interpolation and only with the needed local file descriptor or pipe protocols. M4A uses a private seekable temporary file descriptor that is unlinked before decoding. The server keeps decoded audio in memory for recognition and does not retain raw recordings, including when recognition fails.

| Variable | Default and meaning |
| --- | --- |
| `JARVIS_STT_MODE` | `disabled`. Set `mock` for labeled English/Indonesian transcript fixtures with no external request. Set `openai` to opt in to the fixed OpenAI file-transcription adapter. |
| `JARVIS_STT_OPENAI_KEY` | Blank. Required only in `openai` mode and must stay in server secret configuration. |
| `JARVIS_STT_MAX_BYTES` | 2,097,152 bytes. Valid range 65,536–4,194,304. |
| `JARVIS_STT_TIMEOUT_MS` | 20,000 ms per provider call. Range 1,000–30,000 ms. The upload and decoder have separate timeouts. |
| `JARVIS_STT_USER_TURNS_PER_MINUTE`, `JARVIS_STT_APP_TURNS_PER_MINUTE` | Default 6 and 40. Bounded to 1–20 and 1–200. |
| `JARVIS_STT_USER_DAILY_SECONDS`, `JARVIS_STT_APP_DAILY_SECONDS` | Default 300 and 3,600 seconds. Limits apply across application processes on the same database. |
| `JARVIS_STT_USER_DAILY_MICROS`, `JARVIS_STT_APP_DAILY_MICROS` | Default 45,000 and 540,000 USD micros of admission allowance per UTC day. Zero prevents paid dispatch. |
| `JARVIS_STT_RESERVE_MICROS_PER_SECOND` | Default 150 USD micros per rounded-up decoded second. Configurable from 75 to 10,000. |

OpenAI `gpt-transcribe` receives normalized WAV, optional `en` or `id` language hints and bounded multipart fields at the fixed HTTPS `/v1/audio/transcriptions` endpoint. The adapter never follows redirects and uses standard TLS verification. Automatic language detection omits the hint. The published file-transcription rate reviewed for this release is $0.0045 per minute. OpenAI documents no training or content retention for this endpoint under its standard API data controls. Review current provider terms and your organization's settings before enabling it. [File transcription](https://developers.openai.com/api/docs/guides/speech-to-text) · [Model and pricing](https://developers.openai.com/api/docs/models/gpt-transcribe) · [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

## Authenticated API and storage

| Request | Behavior |
| --- | --- |
| `GET /voice/status` | Mode, whether voice is enabled for the owner, whether external recognition needs the owner's consent, upload byte limit, and duration limit. |
| `POST /voice/transcriptions/:requestId` | UUID and raw M4A, WebM, or WAV body. Returns `{ transcription, language, simulated }`. A repeated accepted ID returns 409. Unsupported media returns 415, invalid recording returns 422, and quota failures return 429. |
| `POST /conversations` | Accepts optional `channel: "voice"` and the existing title. The default remains text. |
| `GET /conversations?channel=voice` | Filters the existing owned, retained history. |
| `PATCH /preferences` | Merges an optional `voice` object with `enabled`, `transcript`, `haptics`, `language` (account, auto, en, id), nullable `voiceId`, `rate` (0.75–1.25), and `externalConsent`. |

Only the submitted, reviewed text becomes a user message. Voice and text use the existing Assistant generation and retained conversation tables, account timezone, context budgets, memory consent, and AI ledger. The client reuses the accepted request ID after an uncertain stream or obtains the stored reply. Explicit recovery reuses a persisted prompt when it is retryable. Mock Lapse reads still use local permission checks. Voice conversations block simulated mutation proposals and never dispatch external writes, and local tool turns stay out of ordinary inference, extraction, and speech playback.

An additive migration introduces `jarvis_speech_usage`, keyed by owner and request UUID. It records provider, model, simulated status, decoded duration, estimated and reserved USD micros, lease and outcome. It holds no audio, transcription, prompt, device ID, provider key, or provider response body. The server reserves per-account and app-wide time and cost before paid dispatch. A request deadline fences crashed workers. Success records a list-price estimate, never provider-confirmed cost. The budget conservatively counts the reservation for the rest of the UTC day even on success. Ambiguous dispatched failures retain their reservations with unknown cost. Neither the client nor the server automatically resubmits a lost request. Platform playback has no JARVIS usage charge.

The API bounds four in-flight transcriptions application-wide and one per account. Each process also rate-limits upload attempts, including invalid recordings, and bounds active uploads and decoders. Metadata older than 30 days is pruned in bounded batches during admission. Rollback removes only this usage table and leaves conversations, preferences, and previous-phase schemas intact.

## Local verification

Use local Compose PostgreSQL, `JARVIS_STT_MODE=mock`, and the configured AI mock model. Run `pnpm test` with FFmpeg installed. The voice suite creates its own database schema and rolls the speech migration back and reapplies it. A controlled HTTP transport checks the approved OpenAI request schema, cancellation and paid accounting without an external call. Tests cover owned voice transcripts, Assistant context, repeat request prevention, mock plugin boundaries, upload validation and lost provider responses.

Chromium exercised dark and light themes at 320, 390, and 430 px with no horizontal overflow. A synthetic microphone fixture ran through real browser capture and WebM encoding, followed by mock recognition, transcript edits, the normal Assistant text stream, and a resumed conversation. The review covered permission denial, mute, playback interruption, stale callback rejection, background cleanup, offline recovery, settings persistence, and sign-out. The Chromium host had no installed speech voices, so audible playback could not be verified. Controlled synthesis callbacks verified playback transitions and interruption, and the native browser failure surfaced an error. Native-device audio sessions and paid OpenAI transcription remain unverified. [Dark captures](screenshots/phase-7-dark.jpg) · [Light captures](screenshots/phase-7-light.jpg)
