# JARVIS architecture

The pnpm workspace contains the Expo mobile app in `apps/mobile` and the NestJS API in `apps/api`. The API retains its health endpoint and Knex setup for the local PostgreSQL Compose service. The Phase 1A mobile experience runs independently of the API.

## Mobile

- `apps/mobile/app` contains Expo Router entry, five primary tabs, and focused stack routes. Voice uses a full-screen modal on native.
- `apps/mobile/src/screens` contains the screen implementations. `theme.ts`, `ui.tsx`, and `orb.tsx` supply design tokens, interaction primitives, and the animated orb.
- `state.tsx` keeps the appearance, onboarding profile, local notes, saved articles, source watchlist, and integration preview toggles in AsyncStorage. Conversation prompts and replies stay in memory for the current session. Credentials and audio are outside the data model.
- `data.ts` defines sample discoveries, source references, suggestions, and a fixed Markdown example. The response renderer formats the example’s emphasis, bullets, and blockquote.
- Expo font and splash modules load the bundled typefaces. Expo Network reports local connectivity on native. The browser uses its online/offline events. Native haptics reinforce deliberate selections when enabled.
- The mobile layer uses system reduced motion for navigation, loading indicators, the orb, and the waveform. Dark, Light, and System are supported. Dark is the initial preview theme.

## Development

Node.js 24.22.3 and pnpm 11.25.0 remain pinned. The Expo SDK remains on 58. Lapse provides technical reference for the Expo Router and dependency conventions. JARVIS uses its own routes, models, storage key, assets, and local database.
