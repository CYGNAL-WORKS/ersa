# 0060: Each backend's mark wears its own color

- Status: accepted
- Date: 2026-12-28
- Supersedes: 0036, in part: a mark drawn in the tile's ink, and which backends have one
- Related briefs: LAY-SHELL

## Context

ADR 0036 drew each backend's mark in the tile's ink and barred a brand color. Antigravity joined the default build on 2026-12-27 with no mark of its own, so its sessions showed the terminal icon that stands for a backend Ersa doesn't know. The owner, using both backends on 2026-12-28: "Icon for antigravity is also wrong. At the same time, it'd be good to have the icons be colored, we're very monochrome right now".

The vendors' terms, read on 2026-12-28:

- **Google.** Its press page (https://antigravity.google/press) offers the Antigravity icon for download and states no terms. Its brand guidance (https://partnermarketinghub.withgoogle.com/brands/google/branding-guidelines/how-to-show-googles-brand/) asks whoever wants to use a product icon to "request permission through our approval form", and says never to use Google's brand colors in one's own work.
- **Anthropic.** Its Trademark Guidelines (https://www.anthropic.com/legal/trademark-guidelines) still ask for approval beforehand, and permit no change to a mark, its color included. Claude Code's legal page allows naming it in plain text.

## Options considered

1. **Google's own Antigravity icon.** The most recognizable. It needs a permission only the owner can request, or his judgment that Ersa may show it without one, as ADR 0036 rests on his judgment for the Claude spark.
2. **A mark drawn for Ersa.** Needs nobody's permission; a person learns it once, from the button's name and tooltip.
3. **Each mark in its vendor's exact brand color.** Claude's own orange (#D97757) falls short of 3:1 on the light theme's canvas (2.8:1), and Google bars its colors.

## Decision

Option 2, until the owner decides on option 1: Antigravity's mark is a ringed planet, drawn for Ersa and unlike Google's arch.

Each built backend's mark wears a color of its own, a role in `docs/design/DESIGN.md`: an orange near Claude's for Claude Code, and a teal for Antigravity. They are Ersa's colors, set by hue and by contrast in each theme, not the vendors' values. The rest of ADR 0036 stands: the Claude spark for Claude Code by the owner's decision, Copilot's icon, which stays in ink until its backend is built, a terminal for a backend Ersa doesn't know, no vendor's mark in Ersa's own name, icon or marketing, and what reopens it.

## Consequences

A person tells their sessions' backends apart by shape and by color. Each backend added needs a mark and a color for both themes, and each palette sets the marks' colors with its own. If the owner decides for Google's icon, it replaces the planet as Google draws it, colors included, and this record's color for Antigravity goes.
