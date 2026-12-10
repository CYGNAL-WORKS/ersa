// Reorder (docs/design/DESIGN.md, Motion: Move): elements marked `data-slide` slide from where they were to where they
// are; what the change brings fades in, and what it takes away fades out where it sat. An element holding an anchored
// layer, such as an open menu, moves by its place rather than a transform, so the layer stays on its anchor.

import { type MotionToken, type Run, play, reducedMotion, timingOf } from "./play";

/** Where an element's layout puts it on the page: a running slide by transform is left out, one by `top` is counted. */
function topOf(el: HTMLElement): number {
  let top = 0;
  for (let at: Element | null = el; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop;
  return top;
}

/** Where a marked element sat, and the element, to fade out from there if the change takes it away: none if folded out of sight. */
export interface Place {
  top: number;
  el: HTMLElement | undefined;
}

/**
 * Where each element marked `data-slide` under `root` sits now, by its mark. Taken just before the commit that changes
 * the rail, so the elements it holds are the ones that commit takes away, never ones that went earlier.
 */
export function placesOf(root: HTMLElement): Map<string, Place> {
  const places = new Map<string, Place>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slide]")) places.set(el.dataset.slide ?? "", { top: topOf(el), el: el.closest("[inert]") ? undefined : el });
  return places;
}

/** A move's duration and easing, named by their motion tokens, how an element with no earlier place comes in, and whether one that has gone fades out. */
interface Move {
  duration: MotionToken;
  easing: MotionToken;
  enters: "fade" | "slide";
  leaves: boolean;
}

/**
 * How the rail rearranges: each tile slides to its new position (DESIGN.md, Motion), what the change brings fades in,
 * and what it takes away fades out (nothing pops in).
 */
const REARRANGE: Move = { duration: "--motion-settle", easing: "--motion-ease-in-out", enters: "fade", leaves: true };

/** How a line slides to its place when another comes or goes, such as the raw log's second problem (DESIGN.md, Motion: Move). */
const LINE: Move = { duration: "--motion-quick", easing: "--motion-ease-out", enters: "fade", leaves: false };

/** How a new session's tile slides in, and the others make room (DESIGN.md, Motion: "A new session's tile"). */
const ARRIVE: Move = { duration: "--motion-slow", easing: "--motion-ease-out", enters: "slide", leaves: false };

/**
 * How the composer's column is carried to the foot by a new session's first send, and back when the start fails
 * (DESIGN.md, Motion: Move; COMPOSER.md, The first send).
 */
const CARRY = { duration: "--motion-slow", easing: "--motion-ease-out" } as const;

// The carry each element is in, so a later one takes over from where it has got to.
const carrying = new WeakMap<HTMLElement, Run>();

/** Where `el` shows now, a carry under way included: what `carry` slides it from. */
export function shownTop(el: HTMLElement): number {
  return el.getBoundingClientRect().top;
}

/**
 * Slides `el` from where it showed, `from` (as `shownTop` read it just before the commit that moved it), to where its
 * layout now puts it, over `motion-slow` with `motion-ease-out`, by a transform, so nothing else moves with it. A carry
 * already under way gives way to this one, which starts where that one had got to: a move cut short goes on from
 * where the element is. With reduced motion it is there at once.
 */
export function carry(el: HTMLElement, from: number): void {
  carrying.get(el)?.supersede();
  carrying.delete(el);
  // Measured once the carry before has let go of it, so this is where its layout puts it.
  const by = from - shownTop(el);
  if (by === 0) return;
  // Its end may run at once, as with reduced motion, before `play` has answered: so it reads the run from here.
  const mine: { run?: Run } = {};
  mine.run = play(el, [{ transform: `translateY(${by}px)` }, { transform: "none" }], timingOf(el, CARRY.duration, CARRY.easing), () => {
    if (mine.run && carrying.get(el) === mine.run) carrying.delete(el);
  });
  if (mine.run) carrying.set(el, mine.run);
}

/**
 * Makes room across a row for `arriving`, an element just drawn at its end, as the context ring at a session's first
 * reading (DESIGN.md, Motion: Move, a line): it fades in where it is, and each of `others`, which it pushed `by` pixels
 * toward the leading edge, slides there from where it sat, all over `motion-quick` with `motion-ease-out`, by a
 * transform. Called in a layout effect, before the page is painted. With reduced motion everything is in place at once.
 */
export function makeRoomAcross(arriving: HTMLElement, others: readonly HTMLElement[], by: number): void {
  play(arriving, [{ opacity: 0 }, { opacity: 1 }], timingOf(arriving, LINE.duration, LINE.easing));
  if (by === 0) return;
  for (const el of others) play(el, [{ transform: `translateX(${by}px)` }, { transform: "none" }], timingOf(el, LINE.duration, LINE.easing));
}

/**
 * Fades out an element React has just removed, where it sat: put back under `root`, out of the layout (the rail's
 * stylesheet places `data-leaving`), out of reach, and with its marks gone so nothing takes it for what is on the page.
 * Bare copies of the ancestors it left with go with it, so it looks as it did among them. It goes once its fade ends,
 * however that ends.
 */
function fadeOut(root: HTMLElement, el: HTMLElement, top: number, timing: KeyframeAnimationOptions): void {
  for (const marked of [el, ...el.querySelectorAll<HTMLElement>("[data-slide], [data-session-id]")]) {
    delete marked.dataset.slide;
    delete marked.dataset.sessionId;
  }
  let ghost = el;
  for (let up = el.parentElement; up; up = up.parentElement) {
    const frame = up.cloneNode(false) as HTMLElement;
    frame.append(ghost);
    ghost = frame;
  }
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.leaving = "";
  ghost.style.top = `${top - topOf(root)}px`;
  root.append(ghost);
  play(ghost, [{ opacity: 1 }, { opacity: 0 }], timing, () => ghost.remove());
}

/**
 * Slides each element marked `data-slide` from where `before` had it to where it is now, over `motion-settle` with
 * `motion-ease-in-out` (DESIGN.md, Motion: "each tile slides to its new position"). One that is new fades in where it
 * is, and one that has gone fades out where it sat. `before` is taken just before the commit that rearranged the rail.
 * A `line` slides over `motion-quick` with `motion-ease-out` instead, and one that has gone simply goes.
 */
export function rearrange(root: HTMLElement, before: ReadonlyMap<string, Place>, pace: "tile" | "line" = "tile"): void {
  slide(root, before, pace === "line" ? LINE : REARRANGE);
}

/**
 * Slides the new elements `arriving`, each marked `data-slide` under `root`, in at their places from above by their
 * own height, fading in, while every other element makes room from where it sat before they were drawn: all over
 * `motion-slow` with `motion-ease-out` (DESIGN.md, Motion: "A new session's tile"). Called in a layout effect, before
 * the page is painted: the arriving elements are taken out of the layout while the rest are measured, then put back.
 */
export function arrive(root: HTMLElement, arriving: readonly HTMLElement[]): void {
  // With reduced motion nothing moves, so nothing is measured either.
  if (reducedMotion()) return;
  const shown = arriving.map((el) => el.style.display);
  for (const el of arriving) el.style.display = "none";
  const before = placesOf(root);
  arriving.forEach((el, i) => {
    el.style.display = shown[i] ?? "";
    // Taken out, it had no place: it has none to slide from.
    before.delete(el.dataset.slide ?? "");
  });
  slide(root, before, ARRIVE);
}

/**
 * Slides each element marked `data-slide` from where `before` had it to where it is now, over `move`; one `before`
 * has no place for comes in as `move` enters, and one no longer there fades out if `move` leaves. While they slide,
 * `root` carries `data-sliding`, so its stylesheet can let a tile show outside the frame it moved into.
 */
function slide(root: HTMLElement, before: ReadonlyMap<string, Place>, move: Move): void {
  const reduced = reducedMotion();
  keepInView(root, before, reduced);
  // With reduced motion nothing moves, and what has gone is simply gone: no ghost is made.
  if (reduced) return;
  const timing = timingOf(root, move.duration, move.easing);
  if (!timing) return;
  // A later slide takes over the mark; this one clears it once its own slides have all ended, only if still its own.
  const mark = String(performance.now());
  let sliding = 0;
  const slid = () => {
    sliding -= 1;
    if (sliding === 0 && root.dataset.sliding === mark) delete root.dataset.sliding;
  };
  // Each slide: the element, its keyframes, and whether it moves by its place rather than a transform.
  const slides: [HTMLElement, Keyframe[], boolean][] = [];
  const marks = new Set<string>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slide]")) {
    const key = el.dataset.slide ?? "";
    marks.add(key);
    const from = before.get(key);
    if (from === undefined) {
      if (move.enters === "slide") slides.push([el, [{ opacity: 0, transform: `translateY(${-el.offsetHeight}px)` }, { opacity: 1, transform: "none" }], false]);
      else play(el, [{ opacity: 0 }, { opacity: 1 }], timing);
      continue;
    }
    const by = from.top - topOf(el);
    if (by === 0) continue;
    // An element marked `data-slide-top`, or holding an open menu, has something placed by anchor, which a transform
    // would take off its anchor. Its stylesheet positions it, so `top` moves it.
    const byTop = el.hasAttribute("data-slide-top") || el.querySelector(".menu") !== null;
    slides.push([el, byTop ? [{ top: `${by}px` }, { top: "0" }] : [{ transform: `translateY(${by}px)` }, { transform: "none" }], byTop]);
  }
  if (move.leaves) for (const [key, { el, top }] of before) if (el && !marks.has(key)) fadeOut(root, el, top, timing);
  if (slides.length === 0) return;
  root.dataset.sliding = mark;
  sliding = slides.length;
  for (const [el, keyframes, byTop] of slides) {
    // `top` moves only a positioned element, and the stylesheet positions a tile only while it holds its menu or shelf.
    // Marked for the slide's length, the module's stylesheet keeps it positioned, so a menu closing part-way leaves
    // it sliding instead of jumping to its end.
    if (byTop) el.dataset.slidingTop = mark;
    play(el, keyframes, timing, () => {
      if (el.dataset.slidingTop === mark) delete el.dataset.slidingTop;
      slid();
    });
  }
}

/**
 * Keeps the marked element holding keyboard focus in view when the change moved it, as a renamed tile sliding to its
 * place in a rail sorted by name: the rail scrolls as little as it can to show it, smoothly while it slides, at
 * once with reduced motion. Measured before any slide starts, so it is where the element comes to rest.
 */
function keepInView(root: HTMLElement, before: ReadonlyMap<string, Place>, reduced: boolean): void {
  const focused = document.activeElement;
  if (!focused || !root.contains(focused)) return;
  const el = focused.closest<HTMLElement>("[data-slide]");
  if (!el || !root.contains(el) || typeof el.scrollIntoView !== "function") return;
  const from = before.get(el.dataset.slide ?? "");
  if (from !== undefined && from.top === topOf(el)) return;
  el.scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
}
