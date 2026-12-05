// The one place the motion module starts an animation from script (docs/design/DESIGN.md, Motion; ADR 0049). Presence,
// size ease and reorder each start theirs here, so three rules hold for all of them in one place: reduced motion starts
// nothing, a motion always ends (a cancel ends it as a finish does), and the gallery can hold any of them part-way.

const REDUCE = "(prefers-reduced-motion: reduce)";

/**
 * Whether nothing should move: the user asked the system for reduced motion, or the window can't say (a test's DOM has
 * no `matchMedia`), so nothing ever waits on the end of a motion that will never run. The module's one predicate.
 */
export function reducedMotion(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia(REDUCE).matches;
}

/** A CSS time, such as a motion token's value, in milliseconds; 0 when it can't be read. */
export function milliseconds(time: string): number {
  const value = parseFloat(time);
  if (Number.isNaN(value)) return 0;
  return time.trim().endsWith("ms") ? value : value * 1000;
}

/** A motion token's name: a duration such as `--motion-settle`, or an easing such as `--motion-ease-out`. */
export type MotionToken = `--motion-${string}`;

/**
 * A motion's timing, read from its tokens where `el` is drawn, so the tokens stay the one source. Undefined when either
 * can't be read, as where no stylesheet is loaded: then nothing moves.
 */
export function timingOf(el: Element, duration: MotionToken, easing: MotionToken): { duration: number; easing: string } | undefined {
  const style = getComputedStyle(el);
  const ms = milliseconds(style.getPropertyValue(duration));
  const curve = style.getPropertyValue(easing).trim();
  return ms && curve ? { duration: ms, easing: curve } : undefined;
}

/** A motion started by `play`. */
export interface Run {
  readonly animation: Animation;
  /** Cancels it without running its end: for a motion that takes over from where this one has got to. */
  supersede(): void;
}

// Every run still going, so reduced motion turned on part-way ends them all at once.
const running = new Set<Animation>();
// Runs the gallery holds part-way: canceled, but not ended, so what they show stays as it was held.
const held = new WeakSet<Animation>();
let unwatch: (() => void) | undefined;

/** While anything runs, listens for reduced motion turning on, and then finishes every run. */
function watch(): void {
  if (unwatch || typeof window.matchMedia !== "function") return;
  const query = window.matchMedia(REDUCE);
  // A test's stand-in for the query may not take listeners; nothing then turns reduced motion on part-way.
  if (typeof query.addEventListener !== "function") return;
  const changed = () => {
    if (!query.matches) return;
    // Each on its own: one that can't finish (it has no end) is canceled, which ends it too, and the rest still finish.
    for (const animation of [...running]) {
      try {
        animation.finish();
      } catch {
        animation.cancel?.();
      }
    }
  };
  query.addEventListener("change", changed);
  unwatch = () => {
    query.removeEventListener("change", changed);
    unwatch = undefined;
  };
}

/**
 * Plays `keyframes` on `el` as a Web Animation, so `getAnimations()` sees it, and runs `end` once it is over: when it
 * finishes, or when anything else cancels it. With reduced motion on, no `el.animate`, or no `timing`, it starts
 * nothing and runs `end` at once: everything appears and goes at once (DESIGN.md, Motion: a motion always ends).
 */
export function play(el: HTMLElement, keyframes: Keyframe[], timing: KeyframeAnimationOptions | undefined, end?: () => void): Run | undefined {
  if (!timing || reducedMotion() || typeof el.animate !== "function") {
    end?.();
    return undefined;
  }
  const animation = el.animate(keyframes, timing);
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    running.delete(animation);
    if (running.size === 0) unwatch?.();
    if (!held.has(animation)) end?.();
  };
  // Resolved on finishing and rejected on canceling: either way it is over. A test's stand-in without it never ends,
  // so it is not counted as running.
  if (animation.finished) {
    running.add(animation);
    watch();
    animation.finished.then(done, done);
  }
  return {
    animation,
    supersede: () => {
      over = true;
      running.delete(animation);
      if (running.size === 0) unwatch?.();
      animation.cancel?.();
    },
  };
}

/** What an animation plays on: its keyframe effect, read by what it offers. */
const effectOf = (animation: Animation) => animation.effect as Partial<KeyframeEffect> | null;

/** The properties an animation moves: a CSS transition's one, or each its keyframes name. */
function moved(animation: Animation): string[] {
  if ("transitionProperty" in animation) return [String(animation.transitionProperty)];
  const frames = effectOf(animation)?.getKeyframes?.() ?? [];
  const skip = new Set(["offset", "computedOffset", "easing", "composite"]);
  return [...new Set(frames.flatMap((frame) => Object.keys(frame)))].filter((name) => !skip.has(name));
}

/**
 * For the gallery: holds every animation under `root` at `share` of its duration for a screenshot, whether CSS or the
 * module started it. Each is paused there, the value it gives each property it moves kept as an inline style, then
 * canceled, so nothing is left to play on to its end; a run of the module's held this way skips its end, so an element
 * leaving stays drawn where it was held. The value is read from the computed style, since `commitStyles` keeps a CSS
 * transition's end rather than where it was held.
 */
export function holdPartWay(root: Element, share: number): void {
  const going = root.getAnimations({ subtree: true });
  for (const animation of going) {
    const length = Number(animation.effect?.getComputedTiming().duration) || 0;
    held.add(animation);
    animation.pause();
    animation.currentTime = length * share;
  }
  // Read once all are held, then kept, then ended.
  const kept = going.map((animation) => {
    const target = effectOf(animation)?.target ?? null;
    const style = target instanceof HTMLElement ? getComputedStyle(target) : undefined;
    return { target, values: style ? moved(animation).map((name) => [name, style.getPropertyValue(name)] as const) : [] };
  });
  kept.forEach(({ target, values }) => {
    for (const [name, value] of values) (target as HTMLElement).style.setProperty(name, value);
  });
  for (const animation of going) animation.cancel();
}
