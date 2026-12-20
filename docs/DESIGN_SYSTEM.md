# JARVIS mobile design system

JARVIS is a calm personal briefing room. Headlines have the cadence of an editorial publication. Controls are quiet and direct. Content earns attention through scale, position, and whitespace. The orb is the one expressive brand element.

## Direction explored

| Direction | Considered treatment | Design decision |
| --- | --- | --- |
| Editorial intelligence | Ink and parchment, serif headlines, green signal, one dominant story | Selected. It gives briefs, reading, and conversation a shared visual language. |
| Precision instrument | Cool graphite, blue glass, compact technical labels | The dense hierarchy made discovery feel like a monitoring interface. |
| Personal journal | Warm paper, clay accents, notebook-like spacing | The warmer palette fit reflection. The green signal carried better from editorial content into Voice Mode. |

## Tokens

Source of truth is `apps/mobile/src/theme.ts`.

| Role | Dark | Light |
| --- | --- | --- |
| Background | `#111310` | `#F7F6EF` |
| Surface | `#1B1E19` | `#F0F0E7` |
| Raised | `#242822` | `#E7EBDD` |
| Ink | `#F2F0E8` | `#1B251C` |
| Muted | `#B2B8AB` | `#4D594B` |
| Faint | `#969E91` | `#586653` |
| Border | `#353C33` | `#CDD4C5` |
| Accent | `#D4EEA1` | `#426321` |
| On accent | `#172015` | `#FFFFFF` |
| Accent wash | `#253323` | `#E3EDCF` |
| Danger | `#FFB0A8` | `#9E392F` |

Use Manrope 400 for body, 500 for input, 600 for secondary controls, and 700 for actions. Instrument Serif regular leads display headlines. Italic is reserved for the greeting name and welcome emphasis. Body text starts at 14/21. Editorial headings range from 30 to 64. Use display size conservatively for long strings and narrow widths.

The spacing scale is 4, 8, 12, 16, 24, 32, and 40. Screen padding starts at 22 on either side. Content is centered and capped at 640. Options and small controls use modest corners. Larger feature surfaces use 18–24. Use the Lucide family at 17–21 with a 1.6–1.8 stroke for controls.

## Components

| Component | Specification |
| --- | --- |
| Screen and PageHeading | Safe-area edges, scrollable content, keyboard handling, optional fixed footer and status notices. One page heading per route. |
| Button and IconButton | Minimum 44 by 44. Primary uses accent and on-accent text. Provide named icon controls, visible feedback, and semantic disabled and selected states. |
| Field | Visible label and error message. Inputs use 16 px type. Use correct keyboard, autocomplete, and submit behavior. |
| Row and Segments | Rows are separated with hairlines. Segments identify selection with the accent underline and accessibility state. Both wrap where required. |
| Notice and StateView | Name the issue, explain its impact, and provide a recovery action when one exists. Do not rely on color alone. |
| LoadingView | A static skeleton preserves layout. An activity indicator runs only when motion is enabled. |
| Orb and OrbitMark | Vector identity with a soft radial glow, precise orbit lines, and a slow breath. The orb sits on an evergreen surface in both themes. Motion is decorative. |
| Voice waveform | The visual demonstration responds to the scripted stage and mute controls. Keep the spoken-state equivalent visible as text. |

Use the shared background and time zone pickers for onboarding and account edits. Keep the current selection visible when collapsed. The shared toggle exposes switch state, and topic chips expose selection and removal actions. Use the screen footer for the primary onboarding action. A page replacement fades in only when motion is allowed. On narrow screens the six Radar tabs wrap into equal rows.

## Accessibility and review

- Validate 4.5:1 contrast for normal text and 3:1 for large text and meaningful icon strokes. Dividers provide structure. Active controls also use labels, shape, or selected state.
- Verify keyboard focus, named controls, logical tab order, and error announcements. Keep the composer reachable with the keyboard open. Avoid fixed text heights.
- Test narrow phones, standard phones, and larger phones in both themes. Review zoom and long text. Check safe areas and prevent horizontal scrolling.
- Respect system reduced motion. Avoid rapid flashes, looping transitions with information content, and haptics on passive changes.
- Confirm navigation, status changes, empty states, unavailable routes, and offline behavior. Label all sample or local states near their relevant actions.
- Review actual screenshots before submitting. Record measured viewport coverage and gaps in native testing.

## Phase 1A browser review

Expo Web was reviewed in Chromium at 320 × 740, 390 × 844, and 430 × 932. The contact sheets show browser captures.

- [Dark theme](screenshots/phase-1a-dark.jpg) shows welcome, Home, Radar, Assistant, and Voice Mode.
- [Light theme](screenshots/phase-1a-light.jpg) shows Home, Radar, an article, and Settings.
- [Forms and states](screenshots/phase-1a-states.jpg) shows registration validation, onboarding, empty Saved, an interrupted voice session, and offline Home.

Visual inspection led to a shorter landscape crop on Radar so the headline remains visible, more separation between the orb and briefing text at narrow widths, and focus isolation for inactive screens. The measured text and action token pairs ranged from 5.33:1 to 16.37:1. The browser checks exercised keyboard submission and focus, long-name wrapping, both motion preferences, local persistence, and recovery from offline and error states.

Native device verification is pending. Browser review and native JavaScript exports do not exercise the system keyboard, hardware haptics, or native screen readers.
