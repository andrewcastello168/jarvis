---
name: jarvis-mobile-design
description: Design, implement, or review JARVIS mobile interfaces, navigation, interactions, themes, and accessibility.
---

Read `docs/DESIGN_SYSTEM.md` and inspect the existing route before editing. Reuse the palette, typography, spacing, and controls from `apps/mobile/src`. If a required pattern is missing, build it once and document it when it will recur.

- Give each screen one clear purpose and visible primary action. Organize content with typography, whitespace, and hairline dividers. Reserve featured surfaces for content that deserves emphasis.
- Use Manrope for controls and reading text, Instrument Serif for editorial headlines, and the shared Lucide stroke. Use the orb for welcome, briefing, and voice. Keep accent color meaningful.
- Design dark and light themes together. Use semantic tokens, safe-area and keyboard insets, and layouts that work at 320 px wide and with enlarged text.
- Provide named controls, selected and disabled accessibility states, visible focus, clear error copy, and touch targets of at least 44 by 44 logical pixels. Respect system reduced motion. Use haptics on intentional native actions.
- Label sample, local, and preview functionality at the point of use. Cover loading, empty, offline, and failure states when they apply.
- Verify actual renders in both themes and at multiple phone widths. Exercise navigation and state changes, check for clipping and horizontal overflow, and record native or browser coverage gaps.
