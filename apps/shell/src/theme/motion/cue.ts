// The cue (docs/design/DESIGN.md, Motion: Cue): a chevron that comes to need the user breathes once where the mark is,
// its tone fading to opacity-breath and back over motion-breathe-once with motion-ease-in-out.

import { play, timingOf } from "./play";

/**
 * Breathes `el` once. Played from script rather than by a style on the element, so nothing waits on its end and
 * moving the element, as the rail does when it re-sorts, never plays it again. With reduced motion it plays nothing.
 */
export function breatheOnce(el: Element): void {
  const low = parseFloat(getComputedStyle(el).getPropertyValue("--opacity-breath"));
  if (Number.isNaN(low)) return;
  // An icon's SVG animates as an HTML element does.
  play(el as HTMLElement, [{ opacity: 1 }, { opacity: low }, { opacity: 1 }], timingOf(el, "--motion-breathe-once", "--motion-ease-in-out"));
}
