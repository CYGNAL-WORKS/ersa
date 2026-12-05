// Presence (docs/design/DESIGN.md, Motion: Exit and Crossfade): what React removes stays where it was, out of reach and
// hidden from assistive technology, while it plays its exit, then goes. Its exit is its enter played back: the module's
// named enters, fade and arrive, run the other way. One that comes back while leaving turns around from where it is.

import { Children, type ReactElement, type ReactNode, type Ref, cloneElement, isValidElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { tokenLength } from "../measure";
import { type Run, play, timingOf } from "./play";

/** The side an element arriving comes from, and so leaves toward. Ersa's words run left to right, so start is the left. */
export type Side = "above" | "below" | "start" | "end";

/**
 * An exit: the named enter it plays back, over its enter's duration with motion-ease-out. *fade* is alpha only;
 * *arrive* fades while it moves space-xs (space-md for the shelf) toward the side it came from.
 */
export type Exit = { duration: "--motion-quick" | "--motion-settle" } & ({ motion: "fade" } | { motion: "arrive"; from: Side; by?: "--space-md" });

/**
 * The keyframes of the enter an exit plays back on `el`, as the module's stylesheet has them: *fade* from transparent;
 * *arrive* from transparent and offset toward the side it comes from, by `translate`, as `motion-arrive` moves, so an
 * exit never gives its element a transform that would make it a containing block. The exit runs them in reverse.
 */
function enterFrames(el: HTMLElement, exit: Exit): Keyframe[] {
  if (exit.motion === "fade") return [{ opacity: 0 }, { opacity: 1 }];
  const by = tokenLength(el, exit.by ?? "--space-xs") || 0;
  const offset = { above: `0 ${-by}px`, below: `0 ${by}px`, start: `${-by}px 0`, end: `${by}px 0` }[exit.from];
  return [
    { opacity: 0, translate: offset },
    { opacity: 1, translate: "0 0" },
  ];
}

/** One slot's presence: what to draw, whether it is leaving, and the ref of the element that leaves. */
export interface Presence<T> {
  /** The value while it is there, the last one while it leaves, and undefined once it has gone. */
  shown: T | undefined;
  /** Whether what is shown is leaving: its owner reads this, as the shelf's tile keeps its tone until its shelf has gone. */
  leaving: boolean;
  /** Put on the element that leaves. */
  ref: (el: HTMLElement | null) => void;
}

/**
 * Keeps `value` drawn after it becomes undefined, while its element plays `exit`, then lets it go. While it leaves, the
 * element is out of reach (`inert`) and hidden from assistive technology; focus inside it is its owner's to move. A
 * value that comes back while leaving turns the exit around from where it is. A cancel, or reduced motion, ends the
 * exit as a finish does: it goes at once. Call it where the value is decided; draw `shown` with `ref` on its element.
 */
export function usePresence<T>(value: T | undefined, exit: Exit): Presence<T> {
  const present = value !== undefined;
  const [wasPresent, setWasPresent] = useState(present);
  const [leaving, setLeaving] = useState(false);
  if (present !== wasPresent) {
    setWasPresent(present);
    setLeaving(!present);
  }
  // The value as last committed, kept for drawing while it leaves: a render React throws away never changes it.
  const kept = useRef(value);
  useLayoutEffect(() => {
    if (present) kept.current = value;
  });
  const node = useRef<HTMLElement | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    node.current = el;
  }, []);
  const latestExit = useRef(exit);
  latestExit.current = exit;
  // The exit, from its start until the element is in reach again or gone: running, turned around, or over and holding
  // the element at its end until React takes it away. Whether it is leaving, as last committed.
  const run = useRef<Run | undefined>(undefined);
  const over = useRef(false);
  const mark = useRef<object | undefined>(undefined);
  const goes = useRef(leaving);
  // How the element was before it left, so coming back gives it back as it was.
  const before = useRef<{ inert: boolean; hidden: string | null }>(undefined);

  useLayoutEffect(() => {
    goes.current = leaving;
    const el = node.current;
    if (!el) {
      // Gone, or nothing was drawn to leave: nothing is left to give back.
      run.current = undefined;
      before.current = undefined;
      if (leaving) setLeaving(false);
      return;
    }
    if (leaving) {
      before.current ??= { inert: el.hasAttribute("inert"), hidden: el.getAttribute("aria-hidden") };
      // The attribute, as React's own `inert` sets it.
      el.toggleAttribute("inert", true);
      el.setAttribute("aria-hidden", "true");
      // Leaving again while turning back: the same motion turns once more, from where it is.
      if (run.current && !over.current) {
        run.current.animation.reverse();
        return;
      }
      const timing = timingOf(el, latestExit.current.duration, "--motion-ease-out");
      // This exit's own mark: its end acts only while it is still the one under way. Its end may come before `play`
      // returns, when it starts nothing.
      const mine = {};
      over.current = false;
      mark.current = mine;
      // Its enter played back, as the module's CSS exits are; held at its end once over, so it never shows again for
      // the moment before React takes it away.
      const back: KeyframeAnimationOptions | undefined = timing && { ...timing, direction: "reverse", fill: "forwards" };
      const started = play(el, enterFrames(el, latestExit.current), back, () => {
        if (mark.current !== mine) return;
        if (goes.current) {
          // Over: React takes it away next. Until then a value that comes back finds it here to give back.
          over.current = true;
          setLeaving(false);
        } else {
          // It came back and its exit has run back to the start: it ends, so nothing holds the element.
          run.current?.animation.cancel();
          run.current = undefined;
          mark.current = undefined;
        }
      });
      if (mark.current === mine) run.current = started;
    } else if (before.current) {
      // Came back while leaving, or just after its exit ended but before React took it away: in reach again, and
      // shown again, its exit turned around from where it has got to, or let go if it was over.
      el.toggleAttribute("inert", before.current.inert);
      if (before.current.hidden === null) el.removeAttribute("aria-hidden");
      else el.setAttribute("aria-hidden", before.current.hidden);
      before.current = undefined;
      if (over.current) {
        run.current?.animation.cancel();
        run.current = undefined;
        mark.current = undefined;
        over.current = false;
      } else run.current?.animation.reverse();
    }
  }, [leaving]);
  // Taken away while it leaves, its exit is let go with it.
  useLayoutEffect(() => () => run.current?.supersede(), []);

  return { shown: present ? value : leaving ? kept.current : undefined, leaving: !present && leaving, ref };
}

/**
 * Presence for keyed children: each child React no longer gives stays in its place among the others while it plays
 * `exit`, then goes. A crossfade is one keyed child whose key changes: the old one leaves while the new one enters, in
 * the same place (its stylesheet stacks them). Each child is an element that takes a ref.
 */
export function Presence({ exit, children }: { exit: Exit; children?: ReactNode }) {
  const now = Children.toArray(children).filter(isValidElement);
  const keys = new Set(now.map((child) => child.key));
  // What was drawn as last committed, leaving children included, and the keys of those that have gone since.
  const last = useRef<ReactElement[]>([]);
  const gone = useRef(new Set<ReactElement["key"]>());
  const [, wentAway] = useState(0);
  const drawn = [...now];
  last.current.forEach((child, i) => {
    if (keys.has(child.key) || gone.current.has(child.key)) return;
    // A child leaving keeps the place it had among the others.
    drawn.splice(Math.min(i, drawn.length), 0, child);
  });
  useLayoutEffect(() => {
    last.current = drawn;
    const still = new Set(drawn.map((child) => child.key));
    for (const key of gone.current) if (!still.has(key) || keys.has(key)) gone.current.delete(key);
  });
  return drawn.map((child) => (
    <Present
      key={child.key}
      exit={exit}
      child={keys.has(child.key) ? child : undefined}
      onGone={() => {
        gone.current.add(child.key);
        wentAway((n) => n + 1);
      }}
    />
  ));
}

/** One child of `Presence`: drawn while given, and while it leaves. */
function Present({ exit, child, onGone }: { exit: Exit; child: ReactElement | undefined; onGone: () => void }) {
  const { shown, ref } = usePresence(child, exit);
  const went = shown === undefined;
  useLayoutEffect(() => {
    if (went) onGone();
    // Only its going matters; a new `onGone` each render is the same instruction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [went]);
  // The child's own ref, if it has one, is kept beside presence's.
  const own = (shown?.props as { ref?: Ref<HTMLElement> } | undefined)?.ref;
  const both = useMemo(() => joined(own, ref), [own, ref]);
  return shown === undefined ? null : cloneElement(shown as ReactElement<{ ref?: Ref<HTMLElement> }>, { ref: both });
}

/** One ref callback that sets both refs. */
function joined(own: Ref<HTMLElement> | undefined, ref: (el: HTMLElement | null) => void): (el: HTMLElement | null) => void {
  return (el) => {
    ref(el);
    if (typeof own === "function") own(el);
    else if (own) (own as { current: HTMLElement | null }).current = el;
  };
}
