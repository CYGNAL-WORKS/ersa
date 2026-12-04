# 0049: Ersa animates with the platform, through one motion module of its own

- Status: accepted
- Date: 2026-12-04
- Supersedes: 0008
- Related briefs: ARCH-CORE

## Context

ADR 0008 chose React 19, an in-app gallery instead of Storybook, and the Motion library "for the transitions CSS handles badly": exits of removed elements and layout animation. Motion was never adopted. The interface animates with CSS and the Web Animations API, written case by case, and on 2026-12-04 the owner asked for one consistent, reproducible way, leaving the technical call to a planning pass.

An inventory of the interface that day found everything on motion tokens but nothing shared beyond a small module of helpers: about 15 enter keyframes that each copy "fade, maybe rise", seven copies of one turning ring, seven different hand-built ways for an element to animate as it leaves, one page fade at two durations, a disclosure chevron at two durations, 36 separate reduced-motion blocks and two predicates for reduced motion in script, and six places that still pop (#480). `DESIGN.md` binds whatever replaces it: motion tokens only, calm, never delaying input, and with reduced motion everything appears at once and nothing loops.

## Options considered

Each was argued for by a separate agent told to attack the leading option, against the inventory and `DESIGN.md`.

1. **The platform behind a motion module of Ersa's own.** CSS for most motion; three primitives on the Web Animations API for what CSS can't do: presence (exit of an element React removes), size ease (to a size only the content knows) and reorder (moving tiles). Strongest case against it: every exit and move becomes house code with no users outside Ersa, the rail's reorder clones ancestors to fade a removed tile out where it sat, and a check that bans keyframes can't stop an agent writing its own leaving state in React.
2. **Motion**, as ADR 0008 named it. Its strongest case: `AnimatePresence` already does what the seven exits do by hand, its layout animation replaces the reorder bookkeeping, and coding agents write it reliably. It loses on `DESIGN.md`: its reduced-motion setting stops transform and layout animation but keeps opacity, so fades still fade and the breath keeps looping. Its layout animation moves by transform, which takes an anchored menu off its anchor; today's reorder moves such a tile by `top` for that reason. Its animations driven by animation frames are invisible to `getAnimations()`, which the gallery's screenshot holds and the end-to-end checks rely on. And the loops, the state changes and about 80 transitions stay CSS, so Ersa would keep two systems.
3. **CSS alone, with View Transitions** for reorder and exit. Its strongest case: an element that stays in the page can leave by CSS alone (`@starting-style` and a discrete `display` transition), with no script and no bookkeeping, and that part is taken into option 1. View Transitions lose: while one runs, the area it covers takes no input and its rendering is held, which would freeze a streaming transcript and swallow clicks in the rail; starting one while another runs skips the first, so tiles jump; and WebKit has no element-scoped transitions.
4. **Another library.** auto-animate was the best of auto-animate, GSAP, React Spring, react-transition-group and Anime.js: it runs on the Web Animations API, is small and dependency-free, and removes exit bookkeeping for the children of one container. It animates only a container's direct children, so it can't move tiles between the rail's groups, reads reduced motion once and never again, and its default exit scales. GSAP's licence is not open source and its own ticker hides it from `getAnimations()`; React Spring is physics with no durations; react-transition-group is dormant.

## Decision

Option 1. No animation library and no View Transitions.

- **One motion module in the theme** defines every keyframe animation and every named motion, and holds the three primitives. A component asks for a motion by name; the only motion it writes itself is a change of its own paint (color, fill, edge, glow, opacity, a chevron's turn) as a CSS transition on motion tokens.
- **One way per kind of motion**, written in `DESIGN.md` (Motion): change, enter, exit, crossfade, resize, move, loop and cue.
- **Reduced motion is one theme rule** that gives every CSS transition and animation no duration, rather than removing it, so each still ends and whatever waits on its end goes on; and one predicate the primitives read before starting anything. A motion cut short ends as a finished one does, so nothing sticks half-gone.
- **Size is eased by script, never by CSS.** Today some regions collapse by a CSS transition of a grid's tracks, a margin or `interpolate-size`, which WebKit lacks; they move to size ease, the one way that also follows contents that change while open.
- **Everything is a CSS animation, a CSS transition or a Web Animation**, so `getAnimations()` sees every motion: the gallery can hold any of them for a screenshot, and tests can see each one run or not run. Nothing is driven frame by frame from script.
- **Nothing waits on a motion before taking input.** A leaving element is out of reach while it leaves, and a motion that is interrupted starts the next from where the element is.
- **A check keeps it that way** (ARCH-CORE-R26).

The rest of ADR 0008 stands unchanged: React 19 and TypeScript, and the gallery as a development-only view inside Ersa with screenshot tests in place of Storybook.

The features this needs are in both webviews: the Web Animations API is long established, and `@starting-style` and discrete `display` transitions are in Chrome 117 and Safari 17.5 (caniuse, read 2026-12-04). Ersa ships for Windows only, on WebView2, which follows Chrome. No minimum macOS is recorded yet; the anchor positioning the interface already uses needs Safari 26, so whatever that minimum becomes, the motion module asks for nothing past it. A popover leaves through presence rather than CSS, which would need the `overlay` property WebKit may lack.

## Consequences

The module and its primitives are Ersa's to keep: a few hundred lines, most of which exist today as helpers. Tickets build the module, convert today's animations kind by kind, and add the check; #473 and #480 fold into them. An agent learns one place and one vocabulary, and the check turns a new hand-made animation into a failing test instead of a review comment.

Choose differently if the primitives keep breaking or grow well past today's helpers, if Motion's reduced-motion setting comes to stop every animation and its layout animation can move an anchored element without a transform, or if WebKit ships element-scoped view transitions that leave the page live while they run. Removing the module for a library later is bounded: every motion starts in one place.
