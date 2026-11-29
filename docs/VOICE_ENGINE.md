# Voice Mode

**Device speech recognition → Assistant API → InferHub → device text-to-speech**

Voice Mode sends the final recognized message as text through the same authenticated `POST /ai/chat` stream as typed Assistant messages. It reuses owned conversation history, context, personalization, memory consent, model routing, idempotency and the existing text inference ledger. Voice conversations still use the existing `voice` channel. JARVIS bills only the configured Assistant text inference. Mock Lapse reads remain permission-checked. Local plugin turns stay out of model context and speech playback. Live Lapse Phase 6B remains postponed.

## Recognition and playback

| Platform | Speech recognition | Speech playback |
| --- | --- | --- |
| iOS | `expo-speech-recognition` 58.0.2 and the system Speech framework | `expo-speech` and installed system voices |
| Android | `expo-speech-recognition` 58.0.2 and the system recognition service | `expo-speech` and installed system voices |
| Web | Web Speech recognition when provided by the browser on a secure origin | Browser Speech Synthesis when available |

The maintainer aligned the 58.x package with Expo SDK 58 and React Native 0.88. JARVIS pins 58.0.2 and uses its config plugin for iOS speech and microphone permissions, Android microphone permission, and discovery of the installed Android service. Native recognition requires a fresh native development build. Use `pnpm --filter @jarvis/mobile exec expo run:ios` or `run:android` on a configured workstation. Expo Go provides the text fallback because it does not include this native module. [Package releases](https://github.com/jamsch/expo-speech-recognition/releases) · [Native project setup](https://docs.expo.dev/develop/development-builds/introduction/)

English uses `en-US` and Bahasa Indonesia uses `id-ID`. Account language selects between them when configured. A previously saved automatic-language preference uses the account language. Availability varies by provider, locale, device and installed language packs. Browser recognition requests local processing when its availability check reports the pack is installed. Android requests local recognition for installed supported packs. iOS requests it when the OS reports local recognition for its current locale and the chosen language matches it. Otherwise the device or browser chooses the recognition service. Speech recognition and installed voices may use the platform's own network service and are not guaranteed to work offline. Browser implementations may require a user gesture to play speech, in which case use the Play control. Unsupported or denied recognition allows typing or keyboard dictation. Audio never reaches the JARVIS API, and the client does not persist recordings. [Browser recognition support and privacy](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)

## Foreground session

1. Tap the microphone to start recognition and grant the system permission when requested. Interim text is displayed for feedback. Native microphone levels are shown when reported by the device.
2. Stop speaking or stop listening to finish a turn. Only the final result is submitted. By default, the text is editable before sending. `autoSubmit` sends the final text immediately.
3. Assistant streams the reply and persists it. `autoPlayback` defaults to enabled and speaks a cleaned portion of the completed reply using the selected platform voice. The full response is retained in the normal conversation. Voice selection, mute, stop and interrupt-to-speak are available. Playback omits private plugin results and strips code, URLs and internal identifiers.
4. With the optional `continuous` setting, recognition can resume after successful playback, following a short quiet interval. This works only inside an explicitly activated foreground microphone session. Recognition never runs during playback. Cancelling, leaving Voice Mode, backgrounding or logout disarms automatic restart. Late callbacks cannot restart old sessions. The session and individual turns are time bounded.

`PATCH /preferences` merges the `voice` settings with existing account preferences. Language, voice, playback rate, auto playback, auto submission, continuous conversation, and transcript display apply independently of transcript retention and memory extraction. Existing legacy preference values are preserved in storage.

## Server and migration

The revision removes JARVIS audio ingestion, speech-provider configuration and speech accounting from the running application. There are no speech endpoints. Published migration `202611290009_phase_7_voice.cjs` is preserved. A forward migration, `202611290010_retire_speech_usage.cjs`, drops the empty former table or renames it to `jarvis_legacy_speech_usage` when historical rows exist. No accounting rows are deleted. Rollback restores the prior table name or recreates the empty table. Account preferences, conversation history and Assistant token usage are unaffected. For existing deployments, roll out the API that stops writing speech records before applying the retirement migration. Historical data remains subject to existing privacy and reconciliation obligations. [Database](DATABASE.md)

## Verification

Run the standard workspace checks against local Compose PostgreSQL. The voice API tests verify text streaming and persistence, existing context and plugin boundaries, preferences, and the empty and populated database migration paths. Use deterministic browser recognition and speech synthesis fixtures to test the foreground state machine without microphone hardware or a paid API. Physical microphone recognition and audible playback require a separate native-device test.

Chromium exercised deterministic English and Indonesian recognition and speech-synthesis events in both themes at 320, 390, and 430 px. The browser sent only Assistant text requests. The checks covered interim and duplicate results, transcript correction, autoplay, interruption, no recognition during playback, foreground resumption, permission denial, background cleanup, sign-out, and typed fallback. Fixture playback verified callbacks and state transitions. Expo config introspection confirmed the native permissions, and autolinking resolved the module on iOS and Android. Physical microphone recognition and audible playback remain unverified. [Dark captures](screenshots/phase-7-dark.jpg) · [Light captures](screenshots/phase-7-light.jpg)
