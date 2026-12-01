// Motion read from the design tokens on the page, so the tokens stay the one source (docs/design/DESIGN.md, Motion).

/** Whether the user asked the system for reduced motion: then nothing slides or eases. */
export function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Whether what leaves fades out, or words crossfade: not with reduced motion, nor where the window can't say (a test's DOM). */
export function fades(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && !reducedMotion();
}

/** A CSS time, such as a motion token's value, in milliseconds; 0 when it can't be read. */
export function milliseconds(time: string): number {
  const value = parseFloat(time);
  if (Number.isNaN(value)) return 0;
  return time.trim().endsWith("ms") ? value : value * 1000;
}

/**
 * Eases an element's height as what it holds changes, over `motion-settle` with `motion-ease-out`. Keep one per
 * element, and call it from a layout effect, before the page is painted.
 */
export class HeightEase {
  private height: number | undefined;
  private running: Animation | undefined;
  private target: number | undefined;

  /** Nothing in it changed: a running ease goes on; otherwise its height is the one to ease from next. */
  hold(el: HTMLElement): void {
    if (!this.running) this.height = el.getBoundingClientRect().height;
  }

  /**
   * What it holds changed: eases to the new height, or, when `eases` is false, takes it at once. With `to`, the
   * height it comes to rest at, given by a caller that knows it without measuring: a running ease toward that same
   * height goes on rather than starting again. With `clipGrowth`, the element is marked `data-easing` while it grows,
   * so what it holds can be clipped to it and never paints over what lies beyond it.
   */
  change(el: HTMLElement, eases = true, options: { to?: number; clipGrowth?: boolean } = {}): void {
    if (this.running && options.to !== undefined && options.to === this.target) return;
    // An ease still running starts the next from where it has got to, and the new height is measured without it.
    const from = this.running ? el.getBoundingClientRect().height : this.height;
    this.running?.cancel();
    this.running = undefined;
    delete el.dataset.easing;
    const to = options.to ?? el.getBoundingClientRect().height;
    this.height = to;
    this.target = to;
    if (!eases || from === undefined || from === to || typeof el.animate !== "function" || reducedMotion()) return;
    const style = getComputedStyle(el);
    const duration = milliseconds(style.getPropertyValue("--motion-settle"));
    const curve = style.getPropertyValue("--motion-ease-out").trim();
    if (!duration || !curve) return;
    const animation = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration, easing: curve });
    this.running = animation;
    if (options.clipGrowth && to > from) el.dataset.easing = "";
    animation.onfinish = () => {
      if (this.running !== animation) return;
      this.running = undefined;
      delete el.dataset.easing;
      this.height = el.getBoundingClientRect().height;
    };
  }
}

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
  duration: `--motion-${string}`;
  easing: `--motion-${string}`;
  enters: "fade" | "slide";
  leaves: boolean;
}

/**
 * How the rail rearranges: each tile slides to its new position (DESIGN.md, Motion), what the change brings fades in,
 * and what it takes away fades out (nothing pops in).
 */
const REARRANGE: Move = { duration: "--motion-settle", easing: "--motion-ease-in-out", enters: "fade", leaves: true };

/** How a new session's tile slides in, and the others make room (DESIGN.md, Motion: "A new session's tile"). */
const ARRIVE: Move = { duration: "--motion-slow", easing: "--motion-ease-out", enters: "slide", leaves: false };

/**
 * Fades out an element React has just removed, where it sat: put back under `root`, out of the layout (the rail's
 * stylesheet places `data-leaving`), out of reach, and with its marks gone so nothing takes it for what is on the page.
 * Bare copies of the ancestors it left with go with it, so it looks as it did among them.
 */
function fadeOut(root: HTMLElement, el: HTMLElement, top: number, timing: KeyframeAnimationOptions): void {
  if (typeof el.animate !== "function") return;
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
  const remove = () => ghost.remove();
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], timing).finished.then(remove, remove);
}

/**
 * Slides each element marked `data-slide` from where `before` had it to where it is now, over `motion-settle` with
 * `motion-ease-in-out` (DESIGN.md, Motion: "each tile slides to its new position"). One that is new fades in where it
 * is, and one that has gone fades out where it sat. `before` is taken just before the commit that rearranged the rail.
 */
export function rearrange(root: HTMLElement, before: ReadonlyMap<string, Place>): void {
  slide(root, before, REARRANGE);
}

/**
 * Slides the new elements `arriving`, each marked `data-slide` under `root`, in at their places from above by their
 * own height, fading in, while every other element makes room from where it sat before they were drawn: all over
 * `motion-slow` with `motion-ease-out` (DESIGN.md, Motion: "A new session's tile"). Called in a layout effect, before
 * the page is painted: the arriving elements are taken out of the layout while the rest are measured, then put back.
 */
export function arrive(root: HTMLElement, arriving: readonly HTMLElement[]): void {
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
 * has no place for comes in as `move` enters, and one no longer there fades out if `move` leaves. While they slide, `root` carries
 * `data-sliding`, so its stylesheet can let a tile show outside the frame it moved into.
 */
function slide(root: HTMLElement, before: ReadonlyMap<string, Place>, move: Move): void {
  if (reducedMotion()) return;
  const style = getComputedStyle(root);
  const duration = milliseconds(style.getPropertyValue(move.duration));
  const easing = style.getPropertyValue(move.easing).trim();
  if (!duration || !easing) return;
  const slides: Animation[] = [];
  const marks = new Set<string>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slide]")) {
    const mark = el.dataset.slide ?? "";
    marks.add(mark);
    if (typeof el.animate !== "function") continue;
    const from = before.get(mark);
    if (from === undefined) {
      if (move.enters === "slide") {
        const keyframes = [{ opacity: 0, transform: `translateY(${-el.offsetHeight}px)` }, { opacity: 1, transform: "none" }];
        slides.push(el.animate(keyframes, { duration, easing }));
      } else el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing });
      continue;
    }
    const by = from.top - topOf(el);
    if (by === 0) continue;
    // An element marked `data-slide-top`, or holding an open menu, has something placed by anchor, which a transform
    // would take off its anchor. Its stylesheet positions it, so `top` moves it.
    const keyframes = el.hasAttribute("data-slide-top") || el.querySelector(".menu") ? [{ top: `${by}px` }, { top: "0" }] : [{ transform: `translateY(${by}px)` }, { transform: "none" }];
    slides.push(el.animate(keyframes, { duration, easing }));
  }
  if (move.leaves) for (const [mark, { el, top }] of before) if (el && !marks.has(mark)) fadeOut(root, el, top, { duration, easing });
  if (slides.length === 0) return;
  // A later slide takes over the mark; this one clears it only if it is still its own.
  const mark = String(performance.now());
  root.dataset.sliding = mark;
  Promise.allSettled(slides.map((slide) => slide.finished)).then(() => {
    if (root.dataset.sliding === mark) delete root.dataset.sliding;
  });
}
