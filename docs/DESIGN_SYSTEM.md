# JARVIS mobile design system

The 100-page JARVIS UI reference defines the current visual direction. Use deep navy surfaces, a periwinkle accent, compact topic chips and simple Manrope headings. Keep the JARVIS orbit mark, animated orb and native Voice controls. The four primary destinations are Radar, Briefing, Assistant and Settings. Keep profile details under Account, followed topics in Radar and memories under Privacy & data.

## Tokens

Source of truth is `apps/mobile/src/theme.ts`.

| Role | Dark | Light |
| --- | --- | --- |
| Appearance canvas | `#0C111C` | `#F6F8FD` |
| Appearance separator | `#293447` | `#DCE3EE` |
| Selected check | `#89D7BC` | `#116B55` |
| Background | `#0C111C` | `#F6F8FD` |
| Surface | `#151D2A` | `#FFFFFF` |
| Raised | `#192334` | `#ECF0FA` |
| Ink | `#F2F4FB` | `#151C30` |
| Muted | `#A4B1C6` | `#59677E` |
| Faint | `#92A1BC` | `#556485` |
| Border | `#293447` | `#DCE3EE` |
| Accent | `#B0B2FF` | `#504CB8` |
| On accent | `#101632` | `#FFFFFF` |
| Accent wash | `#232D48` | `#E8EAFE` |
| Danger | `#FFA8A2` | `#AD3029` |

Use Manrope 400 for body, 500 for input, 600 for secondary controls and 700 for actions and headings. Body text starts at 14/21. Scale titles for narrow screens and allow text to wrap.

The spacing scale is 4, 8, 12, 16, 24, 32, and 40. Screen padding starts at 18 on either side. Content is centered and capped at 640. Options and small controls use modest corners. Larger feature surfaces use 18–24. Use the Lucide family at 17–21 with a 1.6–1.8 stroke for controls.

## Settings

Group related rows under short headings. Use one direct Lapse entry under Connected apps. Keep the back control at the leading edge and the subpage title centered. Appearance uses three radio controls with theme previews on the shared canvas. System follows the device. Keep Daily briefing separate from general notification controls.

## Components

| Component | Specification |
| --- | --- |
| Screen and PageHeading | Safe-area edges, scrollable content, keyboard handling, optional fixed header, fixed footer and status notices. Keep the Radar navigation and Reader back action in the header. Place Explore filters above their results. One page heading per route. |
| Button and IconButton | Minimum 44 by 44. Primary uses accent and on-accent text. Provide named icon controls, visible feedback, and semantic disabled and selected states. |
| Field | Visible label and error message. Inputs use 16 px type. Use correct keyboard, autocomplete, and submit behavior. |
| Row and Segments | Rows are separated with hairlines. Segments identify selection with the accent underline and accessibility state. Both wrap where required. |
| Notice and StateView | Name the issue, explain its impact, and provide a recovery action when one exists. Do not rely on color alone. |
| LoadingView | A static skeleton preserves layout. An activity indicator runs only when motion is enabled. |
| Orb and OrbitMark | Vector identity with a soft radial glow, precise orbit lines, and a slow breath. The orb sits on a navy surface in both themes. Motion is decorative. |
| Voice waveform | Respond to device voice state and microphone controls. Keep the spoken-state equivalent visible as text. |

Use the shared background and time zone pickers for onboarding and account edits. Keep the current selection visible when collapsed. The shared toggle exposes switch state, and topic chips expose selection and removal actions. Use the screen footer for the primary onboarding action. A page replacement fades in only when motion is allowed. Keep the four Radar sections visible. Latest and Sources are inside Explore. Users can type an HH:MM value or pick any individual hour and minute.

## Accessibility and review

- Validate 4.5:1 contrast for normal text and 3:1 for large text and meaningful icon strokes. Dividers provide structure. Active controls also use labels, shape, or selected state.
- Verify keyboard focus, named controls, logical tab order, and error announcements. Keep the composer reachable with the keyboard open. Avoid fixed text heights.
- Test narrow phones, standard phones, and larger phones in both themes. Review zoom and long text. Check safe areas and prevent horizontal scrolling.
- Respect system reduced motion. Avoid rapid flashes, looping transitions with information content, and haptics on passive changes.
- Confirm navigation, status changes, empty states, unavailable routes, and offline behavior. Label all sample or local states near their relevant actions.
- Review actual screenshots before submitting. Record measured viewport coverage and gaps in native testing.

## Historical Phase 1A browser review

Expo Web was reviewed in Chromium at 320 × 740, 390 × 844, and 430 × 932. The contact sheets show browser captures.

- [Dark theme](screenshots/phase-1a-dark.jpg) shows welcome, Home, Radar, Assistant, and Voice Mode.
- [Light theme](screenshots/phase-1a-light.jpg) shows Home, Radar, an article, and Settings.
- [Forms and states](screenshots/phase-1a-states.jpg) shows registration validation, onboarding, empty Saved, an interrupted voice session, and offline Home.

Visual inspection led to a shorter landscape crop on Radar so the headline remains visible, more separation between the orb and briefing text at narrow widths, and focus isolation for inactive screens. The measured text and action token pairs ranged from 5.33:1 to 16.37:1. The browser checks exercised keyboard submission and focus, long-name wrapping, both motion preferences, local persistence, and recovery from offline and error states.

Native device verification is pending. Browser review and native JavaScript exports do not exercise the system keyboard, hardware haptics, or native screen readers.
