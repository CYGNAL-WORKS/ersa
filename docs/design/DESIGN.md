---
version: alpha
name: Ersa
description: Design tokens and rationale for the Ersa desktop application. Follows the DESIGN.md format (google-labs-code/design.md); exported to W3C design tokens JSON for the interface build.
colors:
  # Midnight, the default palette (see Colors). Generated with Leonardo from contrast targets against the canvas. Both themes ship from day one.
  light:
    canvas: "#F1F3F6"
    surface: "#FBFCFD"
    surface-raised: "#F6F7F9"
    ink: "#212429"
    ink-muted: "#505258"
    ink-faint: "#6A6C72"
    line: "#D4D7DB"
    accent: "#2F61E0"
    accent-ink: "#FFFFFF"
    positive: "#217D4C"
    caution: "#7A5E00"
    danger: "#BE4539"
    mark-claude-code: "#AE5528"
    mark-antigravity: "#0B7F7F"
    wash-primary: "#3D6BFF0F"
    wash-secondary: "#8FA6FF0D"
  dark:
    canvas: "#0B0D10"
    surface: "#181A1F"
    surface-raised: "#222429"
    ink: "#D8DBDF"
    ink-muted: "#A6A8AD"
    ink-faint: "#8A8C91"
    line: "#2F3137"
    accent: "#739EFF"
    accent-ink: "#0B0D10"
    positive: "#32A166"
    caution: "#E6B93A"
    danger: "#E66858"
    mark-claude-code: "#E7885D"
    mark-antigravity: "#53C2C1"
    wash-primary: "#3D6BFF14"
    wash-secondary: "#8FA6FF12"
typography:
  ui:
    fontFamily: "'IBM Plex Sans', 'Segoe UI Variable', system-ui, sans-serif"
    fontSize: 14px
    lineHeight: 1.45
  ui-small:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 12px
    lineHeight: 1.4
  heading:
    fontFamily: "Oxanium, {typography.ui.fontFamily}"
    fontSize: 17px
    fontWeight: 600
    lineHeight: 1.3
  wordmark:
    fontFamily: "{typography.heading.fontFamily}"
    fontSize: 40px
    fontWeight: 600
    lineHeight: 1
  prose:
    fontFamily: "{typography.ui.fontFamily}"
    fontSize: 15px
    lineHeight: 1.5
  mono:
    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace"
    fontSize: 13px
    lineHeight: 1.55
rounded:
  sm: 4px
  md: 6px
  lg: 12px
  pill: 999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
  xxxl: 48px
line:
  # Custom group. Stroke widths for borders and rules.
  hairline: 1px
size:
  # Custom group. Fixed layout sizes.
  # The title bar's height, Claude Desktop's on Windows; and a window button's width, the 4px step nearest Windows' own.
  title-bar: 44px
  title-bar-button: 48px
  # The rail's width; a tile fills it.
  rail: 288px
  # The transcript's reading column.
  measure: 720px
  # The widest a chip's list grows; longer text in it is cut with an ellipsis.
  menu: 360px
  # The least a sessions-page row's title keeps beside a long project name.
  row-title-min: 120px
  # The widest a user's message bubble grows, as a share of the reading column.
  bubble-max: 80%
  # The largest an attached image shows in the transcript, either way; it keeps its proportions.
  attachment-image: 224px
  # The height past which a tool card's output or a long permission field scrolls.
  card-max: 224px
  # The state glyph a tile carries, and the dot before an inline problem.
  glyph: 8px
  # The accent mark beside a chip's chosen option.
  option-mark: 4px
  # The context ring's dial: in the session controls, and smaller on a tile.
  ring: 16px
  ring-sm: 12px
  # A control's height: a row in the rail, an icon button, an option.
  control: 28px
  # A small control or mark inside a tile.
  control-sm: 20px
  # A large control: the composer's attach, send and stop buttons.
  control-lg: 32px
  # Icons, by the type beside them: `ui`, `ui-small`, and a mark inside a tile.
  icon: 16px
  icon-sm: 14px
  icon-xs: 12px
  # The shelf's width, beside the tile it pulls out of.
  shelf: 320px
  # The widest a dialog grows, such as the delete question.
  dialog: 360px
  # The workbench: its width when first opened, the least it narrows to, and the most it takes of the width it shares with the transcript.
  workbench: 480px
  workbench-min: 320px
  workbench-max: 50%
  # A row of the developer pane's list: one line of `mono` with room to tell rows apart.
  log-row: 24px
  # The settings page's dialog: the widest and the tallest it grows, as Claude Desktop's; and its column of section names.
  settings: 1024px
  settings-height: 800px
  settings-nav: 220px
  # An image's preview in the composer, square: half an attached image's cap.
  attachment-preview: 112px
stack:
  # Custom group. Stacking orders, lowest first. The two lasting layers are the workbench's resize edge, which lies over the pane beside it, which is placed too, and the title bar, which lies over the tops of the rail, the transcript area and the workbench; both lie under every transient layer. They never meet, since the edge starts beneath the bar, so they share the lowest order. A menu sits above the page it opens over; a question over the window, such as the delete question, above everything. The settings page's veil takes no order: it lies over the rail, the stage and the workbench by its place, and under the title bar and every layer here.
  edge: 1
  title-bar: 1
  menu: 10
  # The shelf lies over the transcript and above a menu.
  shelf: 20
  dialog: 30
material:
  # Custom group. Gradients and fills that give surfaces and controls their material (see Elevation & Depth).
  # `{colors.<role>}` names a color role, so each value follows the theme and the palette.
  # The canvas: the faint wash from the top right and the bottom left over `canvas`.
  wash: "radial-gradient(90% 70% at 100% 0%, {colors.wash-primary}, transparent 75%), radial-gradient(80% 70% at 20% 100%, {colors.wash-secondary}, transparent 75%), {colors.canvas}"
  # Tiles and cards, lit from the top.
  tile: "linear-gradient(to bottom, {colors.surface-raised}, {colors.surface})"
  # The rail, settling toward the canvas at its foot.
  rail: "linear-gradient(to bottom, {colors.surface}, color-mix(in oklab, {colors.surface} 55%, {colors.canvas}))"
  # The primary button.
  primary: "linear-gradient(to bottom, color-mix(in oklab, {colors.accent} 84%, white), {colors.accent})"
  # Under the pointer and while pressed, the primary button's fill darkens: a veil of black over `primary`, the same in both themes, since a veil of ink barely changes a light accent in dark.
  primary-hover: "color-mix(in oklab, black 10%, transparent)"
  primary-pressed: "color-mix(in oklab, black 20%, transparent)"
  # The composer, lit from below, toward the user's hands.
  composer: "linear-gradient(to bottom, {colors.surface}, {colors.surface-raised})"
  # The open session's tile in the rail: a quiet neutral highlight, no accent.
  open-session: "color-mix(in oklab, {colors.ink} 6%, {colors.surface})"
  # Under the pointer, and while pressed: a veil of ink over whatever is beneath.
  hover: "color-mix(in oklab, {colors.ink} 4%, transparent)"
  pressed: "color-mix(in oklab, {colors.ink} 9%, transparent)"
  # A diff card's added and removed lines: a faint tint of the role, so `ink` text keeps its contrast and the sign in the gutter carries the meaning.
  diff-added: "color-mix(in oklab, {colors.positive} 12%, transparent)"
  diff-removed: "color-mix(in oklab, {colors.danger} 12%, transparent)"
  # The veil beneath the settings page: a veil of the canvas, so it dims the window in dark and lightens it in light.
  scrim: "color-mix(in oklab, {colors.canvas} 40%, transparent)"
glow:
  # Custom group. Accent glows as box shadows, built from color roles like `material`.
  # In dark a glow is a soft blur; in light a wide blur reads as a shadow, so light draws a tight tinted ring.
  light:
    # The one focused or waiting element.
    focal: "0 0 0 1px {colors.accent}, 0 0 0 4px color-mix(in oklab, {colors.accent} 16%, transparent), 0 0 12px 2px color-mix(in oklab, {colors.accent} 20%, transparent)"
  dark:
    focal: "0 0 0 1px {colors.accent}, 0 0 16px -4px color-mix(in oklab, {colors.accent} 32%, transparent)"
shadow:
  # Custom group. The soft, short shadow of a transient layer (menus, popovers, drag previews). Light builds it from the ink role, as `glow` builds from accent.
  # Dark uses a fixed black on purpose: its canvas is already near black, so a shadow drawn from a role would not show, and it need not follow the palette.
  light:
    transient: "0 4px 12px -4px color-mix(in oklab, {colors.ink} 14%, transparent)"
  dark:
    transient: "0 4px 12px -4px color-mix(in oklab, black 60%, transparent)"
motion:
  # Custom group. Durations in ms, easings as CSS cubic-bezier.
  instant: 80
  quick: 160
  settle: 260
  slow: 400
  # A chunk of streaming prose fading in to full ink.
  stream: 1000
  # One turn of the ring for work of unknown length.
  loop-ring: 1400
  # The single swell and fade of the chevron of a session that comes to need the user.
  breathe-once: 2400
  # One breath of a working session's glyph in the rail.
  breath: 3000
  ease-out: "cubic-bezier(0.2, 0.8, 0.2, 1)"
  ease-in-out: "cubic-bezier(0.4, 0, 0.2, 1)"
  # Constant speed, for a loop that turns.
  linear: "linear"
opacity:
  # Custom group. How far a breathing mark softens its tone: a working session's glyph, and the chevron of a session that comes to need the user.
  breath: 0.4
  # How far a disabled control fades as a whole, edge, fill, icon and words together: a cue beyond its text color.
  disabled: 0.6
blur:
  # Custom group. How far the window behind the settings page is blurred: slightly, so the session behind stays recognizable (owner, 2026-12-15).
  backdrop: 6px
---

# Ersa design

## Overview

Ersa is an agentic development harness for multi-agent work. The user runs several agents at once and moves between them; the interface makes state legible at a glance and stays out of the way while they read. It looks and behaves like the agentic harnesses people already use (Claude Desktop, Claude in VS Code, VS Code's agents view), so nothing about the conversation has to be learned, and it is more beautiful than they are.

The colors in the front matter are Midnight, the default palette; the faces, type scale, spacing scale, sizes, radii and icons are chosen too. They are explored and reviewed in the Ersa design system (https://claude.ai/code/artifact/9be37025-1765-426d-89fa-0a47c8fa0f37); a choice agreed there is written back here before code uses it. ADR 0019 records why the direction changed.

Principles that resolve trade-offs:

- **Quiet surfaces, one accent.** Almost everything is neutral. Color means something: the accent for what you can act on, an agent at work and a question waiting for you; caution for a permission request and a gauge filling up; danger for a failure and a gauge near its limit; and a backend's own color on its mark, so a person sees whose session each one is.
- **Familiar conversation, readable output.** The user's messages sit in chat bubbles. The agent's output has no bubble and reads as a document in `prose` at the `measure` column. No avatars.
- **Calm and luminous.** One thing draws the eye at a time. Light and depth carry the design: soft tonal gradients give surfaces and primary controls a sense of material, a faint wash keeps the canvas from being flat, and a gentle accent glow marks the one thing that is focused or waiting for you. A screen has one focal glow; everything else rests.
- **Nothing pops in.** Things fade, slide, or glow into place, and leave the same way. Motion shows where something came from or went to, stays calm, never delays input, and uses the motion tokens. With reduced motion on, everything appears at once and nothing loops: the ring and a working glyph hold still at full tone. Motion gives the kinds of motion, the one way to do each, and each moving thing's motion.
- **Both themes are first-class.** Light and dark are designed together. A component is not done until it is right in both.
- **Light on dew.** Ersa is the Greek goddess of dew, a daughter of Selene, the moon. Dew forms under moonlight and catches the first light of morning: a cool, clear, quiet base with small points of brightness. That image is where the palette, the wash and the glow take their character from, and it is what keeps Ersa from looking like every other developer tool.
- **Attention is an edge or a glyph, never a fill.** A session that needs the user shows a chevron where its state glyph would be, in the tone of what it wants. A failed one shows the danger glyph. Filled attention rows are forbidden: with ten sessions they become a wall of color within a week. The open session is visibly distinct from the others, quietly.

## Colors

Two token sets, `light` and `dark`, with identical names, so components name a role and never a value. `canvas` is the window background; `surface` is a pane or card; `surface-raised` is a hovered or focused card. `ink` levels carry text hierarchy. `line` is the only border color. `accent` marks what can be acted on, an agent at work, and a question waiting for the user. `caution` is yellow and marks a permission request and a gauge past half; `danger` marks a failure and a gauge near its limit; `positive` marks success. Semantic colors appear on glyphs, icons and inline status, never as large fills; the one tint is a diff line's (`material-diff-added`, `material-diff-removed`), faint enough that its text keeps `ink`.

`mark-claude-code` and `mark-antigravity` color a backend's mark and nothing else, so a person tells their sessions' backends apart at a glance. The owner, 2026-12-28: "it'd be good to have the icons be colored, we're very monochrome right now" (ADR 0060). Claude Code's is a warm orange and Antigravity's a teal, far apart in hue from each other and set between the hues of `danger`, `caution`, `positive` and `accent`, so neither reads as a state. A backend that is added takes a color the same way. `RAIL.md` (The backend's icon) says how a mark wears it.

Text meets 4.5:1 against its background; a control's edge, a state glyph and a backend's mark meet 3:1, the mark on every fill a tile, a row or the backend button can take, pressed included. Every `ink` level, `ink-faint` included, meets 4.5:1 against `canvas`, `surface`, and `surface-raised`, so `ink-faint` is safe for placeholders and disabled text, and `ink-muted` stays a clear step above it. A disabled control faded to `opacity-disabled` (Pointer and press) falls below that, the one exception, as the accessibility guidelines exempt an inactive control from contrast. Generate the palette from these targets (the Leonardo method: name each role's contrast against the canvas and derive both themes from it) rather than picking hex values by eye. `caution` is the one role set by eye: the owner chose yellow, and its light value is as light as keeps 4.5:1 on every fill a tile can take (`docs/design/RAIL.md`).

`wash-primary` and `wash-secondary` are the two colors of the canvas wash, carrying their own low alpha, so a palette sets how faint its wash is.

**Palettes.** A palette is one complete set of these tokens for both themes, and the user chooses theirs in Ersa's settings, as Slack users choose their colors. That choice is far off and needs its own brief before it is built. Midnight is the default and its values are the front matter above: near-black neutrals with a deep, saturated blue. Moonlit (blue-black night with a moonlight blue), Nocturne (deep indigo with periwinkle-lavender), Moonrise (blue-black with a soft champagne gold) and Selene (silver greys with the same gold) are offered too; all five come from "light on dew" and are compared in the design system's Palette card. Their values are written here when choosing a palette is built. Every palette meets the contrast targets above in both themes, and because components name roles, a palette changes no component. A gold accent sits close to `caution`, so Moonrise and Selene need their caution separated before they ship.

## Typography

Type is assigned by role, never by face: `ui` for controls, the rail and tiles; `ui-small` for captions and labels; `prose` for words in the transcript, slightly larger and looser for sustained reading; `heading` for titles; `wordmark` for the Ersa wordmark; `mono` for code, paths and command output. Headings are rare and small; the transcript's hierarchy comes from spacing.

Numeric readouts (context, cost, counts, durations) are set in the UI face with tabular figures, so digits do not jitter as values change. `mono` is for code and what the user may copy, not for numbers on their own.

The faces: Oxanium for the wordmark and titles (`wordmark`, `heading`), IBM Plex Sans for everything scanned and read (`ui`, `ui-small`, `prose`), and JetBrains Mono for code (`mono`). Code is set with ligatures off, so it shows the characters that were typed. All three are bundled with the interface, so every machine renders them rather than a fallback.

The agent's text stays in IBM Plex Sans: a serif for `prose` was tried and rejected as harder to read.

The wordmark has its own size, much larger than `heading`, and is drawn in `ink`, not `ink-muted`: it is the one large mark on the new-session screen.

## Layout

Every gap, padding and size is a named step on one scale, on a 4px grid, and a size between two steps is a token of its own (the token check refuses a step scaled by a number, halving included); space shows grouping, and the gap grows with the distance between ideas. The transcript keeps a reading column of comfortable width (`measure`) however wide the window gets. The rail is `rail` wide (288px, as Claude Desktop's session list; VS Code's and Zed's default to 300px), and a tile fills it. Small marks take a `size` token, not a spacing step: `size-glyph` for a tile's state glyph and the dot before an inline problem, `size-option-mark` for the mark beside a chip's chosen option, `size-ring` for the context ring in the session controls and `size-ring-sm` for it on a tile. A control's height is `size-control`, or `size-control-sm` inside a tile, and an icon is `size-icon`, `size-icon-sm` or `size-icon-xs`, by the type beside it. The shell layout is specified in `LAY-SHELL`.

**Turns are grouped by space.** A turn is a message to the agent, usually the user's, and everything the agent does in answer. Inside a turn, blocks (messages, tool cards, permission requests) sit `space-md` apart, so a turn reads dense and more of the conversation fits on screen. Between turns, before each user message except the first, the gap is `space-xxxl`, so each turn reads as one group without a divider. Claude Desktop uses about 11px inside a reply and 50 to 70px between turns.

The user's message bubble sits at the right of the reading column, as wide as its words up to `bubble-max`, filled `surface-raised` with a `line` edge. It is padded `space-md` above and below and `space-lg` at the sides. It shows no label: its place says who wrote it, and assistive technology still hears "You". A message's attachments sit in the bubble above its words, wrapping from its trailing edge, `space-sm` apart and `space-sm` above the words. An image shows as itself, at most `size-attachment-image` either way and keeping its proportions, with a `line` edge and `radius-md`. The bubble shows at once, and an image's place takes its final size from the start, read from the image's own header, with width and height swapped when the image's orientation turns it a quarter, as a phone photo's often does; so nothing moves. Until the image is drawn its place is `material-tile`, and the image fades in over `motion-quick`. An image that fails to draw after its place is set keeps that place and shows the image icon and "Attached image" in it. An image of a kind the window can't show, or one that fails to load, is the composer's attachment with an image icon and without its detail or remove, named "Attached image". A file or folder is the composer's attachment (`COMPOSER.md`, Attachments) without its detail or remove, named by the last part of its path. An image keeps no name or path, so its accessible name is "Attached image". A file or folder takes keyboard focus, shown by an `ink` edge, and under the pointer takes `material-hover`, pressed `material-pressed`; its accessible name and tooltip give the path the agent was given. The tooltip shows while the pointer rests on it, while it has keyboard focus, and after a press on touch, until the next press anywhere; Escape hides it while focus or the pointer stays, until either leaves and comes back.

A message from another session (FLOW-CO-WORK-R02) sits where the user's bubble sits and takes its shape: as wide as its words up to `bubble-max`, with a `line` edge, `radius-lg` and the same padding. It is filled `surface`, so the user's own bubble stays the one raised surface and a peer's message never reads as the user's. Above its words, `space-xs` apart, a header names the sender on one line: Lucide's messages-square icon at `size-icon-xs` in `ink-faint`, then "From" and the sending session's name in `ui-small`, `ink-muted`, a long name cut with an ellipsis. Assistive technology hears "Message from" and the name. When the backend gives no name, the header reads "From another session". Like a user's message, it starts a turn, so the turn gap comes before it, even when it arrives while the agent is working. When the window can open the sending session, the header is a control that opens it (FLOW-CO-WORK-R04), looking the same at rest: under the pointer and pressed its words read `ink`, with keyboard focus it takes an `ink` edge with `radius-sm`, and its tooltip and name are "Open" and the session's name. Focus then goes to the opened session's composer, or to its tile when it has none. While Ersa can't reach Core the header stays and is unavailable (Pointer and press). A sender the window can't open is named with no control.

## Elevation & Depth

Depth comes from tone and light, not from drop shadows:

- **Material.** Surfaces, cards and primary controls carry a soft top-lit tonal gradient between neighbouring surface steps. It should be felt more than seen.
- **Wash.** The canvas carries a very faint wash of `wash-primary` from the top right and `wash-secondary` from the bottom left, so it is never purely flat. It is barely there; if it is noticed first, it is too strong.
- **Focal glow.** The one focused or waiting element (an open permission request, a question the user answers before going on such as whether to trust a folder, or, when neither is open, the focused composer) glows in the accent and fades in as it arrives, over `motion-settle` with `motion-ease-out`. In dark it is a soft blur; in light a wide blur reads as a shadow, so it is a tight tinted ring instead.
- **Veil.** The settings page alone lays a veil over the window behind it: `material-scrim`, the canvas at 40%, with the window blurred by `blur-backdrop`, slightly, as the owner asked (2026-12-15), so the session stays recognizable (`SETTINGS.md`). A question over the window, such as the delete question, lays none: the window beneath it is not dimmed, and over the settings page its veil stays as it is. The veil takes no `stack` token: it lies under the title bar, its menus and a question over the window, and the settings dialog on it carries `shadow-transient` as a transient layer does.
- **Not a halo.** No luminous backdrop or halo around the window: tried, and too strong.

Each of these is a token, built from color roles so it follows the theme and the palette. `material-wash` is the canvas. `material-tile` lights tiles and cards from the top, `material-rail` settles the rail toward the canvas at its foot, `material-primary` is the primary button, which under the pointer and pressed lays `material-primary-hover` and `material-primary-pressed` over it, a veil of black, and `material-composer` is the composer. The open session's tile is `material-open-session`, a quiet neutral highlight with no accent outline. `material-hover` and `material-pressed` are a veil of ink over whatever is beneath. `material-scrim` is the settings page's veil. `glow-focal` is the focal glow. Light and dark set their own glows; the materials are the same in both. While a permission request is open in the transcript it holds the focal glow (the shelf carries none: `RAIL.md`), and the focused composer shows its focus by its edge alone, so the screen keeps one focal glow.

**Pointer and press.** A control with an edge (a button) shows the pointer by its edge turning `ink-faint` and its fill stepping up a surface, and sinks to `canvas` when pressed, its edge turning `ink`. A control without an edge (a tile, a project heading, a quiet row, an icon button, a chip, an option in a chip's list) takes `material-hover` under the pointer and `material-pressed` when pressed, inside `radius-md` corners (a chip's are `radius-pill`), and with keyboard focus its edge turns `ink`. The transcript header's title, which a click turns into its rename field, shows the text cursor under the pointer, with no frame or fill (owner, 2026-12-15). **Unavailable**, a button (the primary included), an icon button or a chip, the Worktree checkbox among them, reads `ink-faint` and fades as a whole to `opacity-disabled`, edge, fill, icon and chevron with it, as VS Code and Claude Desktop fade a disabled control, and does not change under the pointer. An unavailable option in a list reads `ink-faint` and does not fade, the row of a tool group that a waiting call holds open keeps its tone (`TRANSCRIPT.md`, Tool groups), and a chip showing a session's value under a session is at rest, not unavailable. Send with nothing to send keeps its own look (`COMPOSER.md`).

Shadows are kept for transient layers (menus, popovers, drag previews), soft and short: `shadow-transient`, with `radius-lg` corners. A transient layer stacks above the page it opens over by a `stack` token (`stack-menu`), never a bare number. So do the two lasting layers. The workbench's resize edge (`stack-edge`) lies over the pane beside it and under every transient layer, as VS Code's sashes lie over the views they divide and under its menus, so the whole strip takes the pointer and an open menu still covers it. The title bar (`stack-title-bar`) lies over the tops of the rail, the transcript area and the workbench in the same way (`TITLE-BAR.md`).

## Motion

Motion shows where something came from or went to. Every motion in Ersa is one of the kinds below, and each kind is done one way, through the theme's motion module (ADR 0049): it defines every keyframe animation and every named motion, and holds the three primitives, presence, size ease and reorder, which run on the Web Animations API. A component names the motion it wants; the only motion it writes itself is a change of its own paint. A check fails a change that animates any other way (ARCH-CORE-R26).

| Kind | What moves | Tokens | The one way |
|---|---|---|---|
| Change | A control's paint under the pointer, pressed, focused or chosen; a kept control fading in and out, such as More or Copy, or a tooltip; a chevron's turn; a gauge filling to its value; the focal glow | `motion-quick`, `motion-ease-out`; a gauge and the focal glow `motion-settle` | A CSS transition in the component's own stylesheet, of these and nothing else: color, background, border color, text decoration color, shadow, opacity, visibility, a gauge's stroke, and a transform that turns. |
| Enter | Something drawn that wasn't there: a page, a dialog, a menu, a note, a status message, an attachment | `motion-quick` for a menu, a chip's list, an attachment or a mark; `motion-settle` for a page, a dialog, a note or the status line; `motion-ease-out` | A named enter from the module: *fade*, alpha only; or *arrive*, a fade while it moves `space-xs` from the side it comes from (`space-md` for the shelf). |
| Exit | Something going away | As its enter | Its enter played back. What stays in the page while hidden, such as a rail note or a project heading's "Not trusted" and count, leaves by the module's CSS: hidden, its `display` held until the fade ends. What React removes, such as a menu, a chip's list, the sign-in note, an attachment or replaced words, leaves through presence, which keeps it where it was, out of reach and hidden from assistive technology, plays its exit, then lets it go; a tile the rail stops showing leaves by reorder instead (Move). One that comes back while leaving turns around from where it is. An exit lingers where its enter began, so a region that closes around something leaving clips its own contents while it closes. |
| Crossfade | One place whose contents change, such as the sign-in note's words, the shelf's next request or Send becoming Stop | `motion-quick`, `motion-ease-out` | The old contents exit as the new enter, both by fade, in the same place. |
| Resize | A region whose size its contents decide, as it opens, closes or its contents change: the status line's room, a rail note, a tool card, a collapsing project, the workbench, the developer pane's detail and filter | `motion-settle`, `motion-ease-out` | Size ease, on either axis, from the size it had to the size it has, starting again from where it has got to when the size changes mid-way. A region that closes to nothing is let go once it has closed. CSS doesn't resize: no transition of a height, a width, a margin, a padding or a grid's tracks. |
| Move | Tiles that change place in the rail, a new tile making room, the composer carried to the foot by a new session's first send (`COMPOSER.md`, The first send; `motion-slow`, `motion-ease-out`), and a line that slides to its place when another comes or goes, such as the raw log's second problem | `motion-settle`, `motion-ease-in-out`; a new tile `motion-slow`, `motion-ease-out`; a line `motion-quick`, `motion-ease-out` | Reorder: each element slides from where it was; what the change brings fades in, and what it takes away fades out where it sat. An element holding an anchored layer, such as an open menu, moves by its place rather than a transform, so the layer stays on its anchor. |
| Loop | Work under way: the turning ring, a working glyph's breath | `motion-loop-ring`, `motion-linear`; `motion-breath`, `motion-ease-in-out` | A named loop from the module, applied only while the work runs. |
| Cue | A chevron that comes to need the user | `motion-breathe-once`, `motion-ease-in-out` | The module's breathe-once, played once where the mark is. |

Rules every kind keeps:

- **Never delays input.** Nothing waits for a motion before it takes input, and what is leaving is out of reach. A motion interrupted by a change starts the next from where the element is; it never queues or jumps.
- **A motion always ends.** A motion that is cut short, or never runs, ends the way a finished one does: what was leaving goes, and what waits on its end goes on. Nothing is left half-shown or out of reach, except a motion the gallery holds part-way for a screenshot, which stays where it was held.
- **Reduced motion is one rule.** With reduced motion on, one rule in the theme gives every transition and animation no duration and one iteration, so each ends at once and its end still arrives, and the primitives start nothing: everything appears and goes at once, and nothing loops. A component never writes its own reduced-motion rule for motion; it writes one only for how it looks when still, such as a ring that holds still open by a quarter.
- **Seen by the tests.** Every motion is a CSS transition, a CSS animation or a Web Animation, never a change driven frame by frame from script, so the gallery can hold any motion part-way for a screenshot and a test can see whether one runs. The one exception is the rail's scroll to a moved tile or heading that holds keyboard focus (Each moving thing): the platform's own smooth scroll, started by the motion module, which the gallery can't hold.

### Each moving thing

Each moving thing has one motion, reviewed live in the design system's Motion card:

- **A sent message** fades in at the foot of the transcript: alpha only, over `motion-slow` with `motion-ease-out`, and no movement. A message flying in was tried and rejected.
- **Streaming prose** fades in chunk by chunk, as Claude Desktop's does: each piece of the agent's text fades from transparent to full ink over `motion-stream` with `motion-ease-out` as it arrives, with no movement. Text read from the session record when a session opens appears at once; only text arriving live fades, and so does what a session this window has just started from the new-session screen first shows (`COMPOSER.md`, The first send).
- **Work in progress** loops only while it runs. Work of unknown length, such as a running tool call, shows a ring that turns once per `motion-loop-ring` at constant speed (`motion-linear`), a duration within Material's, MUI's, and Fluent's. Work whose progress can be measured shows a bar that fills to its value, easing each change over `motion-settle` with `motion-ease-out`; it doesn't loop. A text shimmer was tried and is not used: it is a skeleton-loading pattern, not a sign of work under way.
- **A working session's glyph** in the rail breathes: its tone swells and softens to `opacity-breath` and back on a `motion-breath` loop with `motion-ease-in-out` for as long as the session works. The breath is the glyph's own tone, not a glow, so the screen's one focal glow stays where it is. It never blinks or ripples outward; shimmering titles and pulse rings were rejected.
- **Status never moves a tile.** Nothing reorders the rail on its own: a session that comes to need the user shows its chevron, which breathes once where it is, one fade of its tone to `opacity-breath` and back over `motion-breathe-once` with `motion-ease-in-out`. When the user regroups or re-sorts the rail, pins a session or moves it to a section, a turn ends while the rail is sorted by last activity, a session's name changes while the rail is sorted by name, or Core corrects the date created of a session with no activity yet, each tile slides to its new position over `motion-settle` with `motion-ease-in-out`, so the eye can follow it. When the tile or heading holding keyboard focus slides out of sight, the rail scrolls as little as it can to show it, smoothly, and at once with reduced motion. Archiving or unarchiving a session the rail then stops or starts showing is a reorder too: its tile fades out where it sat as the tiles below slide up, or fades in where it lands as the others make room, over the same duration and easing; it does not slide in as a new session's does. A new session's tile, a fork's included, slides in at its place in the rail over `motion-slow` with `motion-ease-out`, while the others make room over the same duration and easing.
- **The shelf** slides out from the tile it belongs to and back: `RAIL.md` (The shelf) gives its motion.
- **The working mark**, the animated mark at the foot of a turn beside the elapsed time and tokens, is open: it is to be designed as a family of marks.

## Shapes

Corners come from a small set of radii assigned by role, so things of one kind share one shape: `radius-sm` for small things inside a card (an output block), `radius-md` for controls and cards (buttons included, as Claude Desktop's are, though Ersa's are a step squarer on the owner's word) and for an option inside a floating layer, so its corners nest within the layer's, `radius-lg` for floating layers, the user's message bubble and a message from another session, and `radius-pill` for pills. Panes have no radius; they meet at lines. Every line is `hairline` wide; focus and state change a line's color, never its width.

## Iconography

Icons are Lucide, drawn as Lucide draws them: an even stroke with round ends, 2 units wide on Lucide's 24-unit grid, so the stroke scales with the icon and stays in step with the type beside it. Each icon is sized to that type. Which Lucide package the interface takes is decided by the first ticket that draws an icon, under ADR 0015. An icon sits beside a label unless it is universally understood (close, copy, search), and then it has a tooltip and an accessible name. Icons take ink colors, except a mark that carries state: a tile's chevron, and the shield on a project that is not trusted. That shield is also the one icon that stands without its label though it isn't universally understood, on a collapsed project heading; `RAIL.md` gives the rule. The exceptions are a backend's mark, a filled glyph of the backend's own in the backend's color (ADR 0060, `RAIL.md`), and the window buttons in the title bar, which Ersa draws in the shapes of Windows' own caption glyphs, with `hairline` strokes, so the window's corner looks like every other window's (`TITLE-BAR.md`).

## Components

Component style tokens are added here as component briefs reach `ready`. Each component brief (`CMP-*`) lists the tokens it consumes; this section holds the values.

- **The title bar, its menu and the window buttons**: `docs/design/TITLE-BAR.md`. Read it before changing any of them.
- **The rail, a project heading and a tile**: `docs/design/RAIL.md`. Read it before changing any of them.
- **The composer and the session controls**: `docs/design/COMPOSER.md`. Read it before changing either.
- **The transcript's formatted text, tool cards and diff cards**: `docs/design/TRANSCRIPT.md`. Read it before changing any of them.
- **The workbench and the developer pane**: `docs/design/WORKBENCH.md`. Read it before changing either.
- **The settings page, its sections and their settings**: `docs/design/SETTINGS.md`. Read it before changing the page or adding a setting.

## Do's and Don'ts

- Do take every color, size, radius, duration and transition from a token here; a raw value in interface code is a defect.
- Do give every state (hover, focus, pressed, disabled, loading, empty, error) a deliberate appearance in both themes.
- Do use the motion tokens for every transition, and keep motion calm.
- Do take every motion from the motion module by its kind (Motion); write keyframes, a script-started animation or a leaving state of your own nowhere else.
- Do bring things in with a fade, a slide, or a glow, and take them out the same way; nothing pops in.
- Do loop only while work runs, and stop every loop when reduced motion is on.
- Do keep a tile in place when its status changes: its mark changes and breathes, the tile stays. Move tiles only as Status never moves a tile lists (Each moving thing).
- Do keep the rail and tiles visually quieter than the transcript, so attention lands on the conversation.
- Do add a token and a reason for every new color, gradient or glow.
- Do keep one focal glow per screen.
