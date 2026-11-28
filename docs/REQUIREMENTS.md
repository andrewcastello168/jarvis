# JARVIS requirements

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
