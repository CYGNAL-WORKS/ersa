// Size ease (docs/design/DESIGN.md, Motion: Resize): a region whose size its contents decide eases, on either axis, from
// the size it had to the size it has, over motion-settle with motion-ease-out, starting again from where it has got to
// when the size changes mid-way. A region that closes to nothing is let go once it has closed. CSS never resizes.

import { type RefObject, useLayoutEffect, useRef } from "react";
import { type Run, play, timingOf } from "./play";

/** What a change asks of the ease beyond the new size. */
export interface SizeChange {
  /** The size it comes to rest at, given by a caller that knows it without measuring; a running ease toward the same size goes on. */
  to?: number;
  /** The size to ease from when no ease is running, given by a caller that knows it, such as 0 for a region just drawn. */
  from?: number;
  /** Marks the region `data-easing` while it grows, so its stylesheet can clip what it holds and nothing paints beyond it. */
  clipGrowth?: boolean;
  /** Marks it while it shrinks too: for a region that closes as what it held leaves, still drawn, as the note's room does. */
  clipShrink?: boolean;
  /** An element kept at the larger of the two sizes while the region eases, so what it holds doesn't reflow. */
  steady?: HTMLElement;
  /** Called once an ease to nothing ends, however it ends: its owner then lets the region go. Held at nothing until then. */
  onClosed?: () => void;
}

/**
 * Eases an element's size on one axis as what it holds changes. Keep one per element, and call it from a layout
 * effect, before the page is painted. It measures only when asked: in `hold`, and in `change` unless given `to`.
 */
export class SizeEase {
  private size: number | undefined;
  private run: Run | undefined;
  private target: number | undefined;
  private easing: object | undefined;
  // A close to nothing that has ended, holding the region at nothing until its owner lets it go.
  private closed: Animation | undefined;

  constructor(private readonly axis: "height" | "width" = "height") {}

  private measure(el: HTMLElement): number {
    return el.getBoundingClientRect()[this.axis];
  }

  /** Nothing in it changed: a running ease goes on; otherwise its size now is the one to ease from next. */
  hold(el: HTMLElement): void {
    if (!this.run) this.size = this.measure(el);
  }

  /** What it holds changed: eases to the new size, or, when `eases` is false, takes it at once. */
  change(el: HTMLElement, eases = true, options: SizeChange = {}): void {
    if (this.run && options.to !== undefined && options.to === this.target) return;
    // Asked again before its owner let it go after closing: what held it at nothing lets go, so it is measured as drawn.
    this.closed?.cancel();
    this.closed = undefined;
    // An ease still running starts the next from where it has got to, and the new size is measured without it.
    const from = this.run ? this.measure(el) : (options.from ?? this.size);
    this.run?.supersede();
    this.run = undefined;
    delete el.dataset.easing;
    const steady = options.steady;
    if (steady) steady.style[this.minimum] = "";
    const to = options.to ?? this.measure(el);
    this.size = to;
    this.target = to;
    const closes = to === 0 && options.onClosed !== undefined;
    if (!eases || from === undefined || from === to) {
      if (closes) options.onClosed?.();
      return;
    }
    if (steady) steady.style[this.minimum] = `${Math.max(from, to)}px`;
    if ((options.clipGrowth && to > from) || (options.clipShrink && to < from)) el.dataset.easing = "";
    const timing = timingOf(el, "--motion-settle", "--motion-ease-out");
    // Closing to nothing, it stays at nothing once ended, until its owner lets it go; otherwise the stylesheet's size
    // takes over again, so nothing stays in `getAnimations()`.
    const frames = [{ [this.axis]: `${from}px` }, { [this.axis]: `${to}px` }];
    // This ease's own mark: its end acts only while no later change has taken over. Its end may come before `play`
    // returns, when it starts nothing.
    const mine = {};
    this.easing = mine;
    this.run = play(el, frames, timing && (closes ? { ...timing, fill: "forwards" } : timing), () => {
      if (this.easing !== mine) return;
      this.easing = undefined;
      if (closes) this.closed = this.run?.animation;
      this.run = undefined;
      delete el.dataset.easing;
      if (steady) steady.style[this.minimum] = "";
      if (closes) options.onClosed?.();
      else this.size = this.measure(el);
    });
  }

  private get minimum(): "minHeight" | "minWidth" {
    return this.axis === "height" ? "minHeight" : "minWidth";
  }
}

/**
 * Size ease for a region kept in the page whose stylesheet gives its size, such as one that closes to nothing while
 * folded: give the returned ref to the region, and `shown` the value that decides its size (open or not, the words it
 * holds). Each render with the same `shown` holds the size it is drawn at, so the next change eases from there, rewraps
 * meanwhile included; a new `shown` eases to the size the stylesheet now gives. Once an ease ends, nothing it set is
 * left on the region, and the stylesheet's size rules again.
 */
export function useSizeEase<T extends HTMLElement>(shown: unknown, axis: "height" | "width" = "height", options?: SizeChange): RefObject<T | null> {
  const region = useRef<T>(null);
  const ease = useRef<SizeEase>(null);
  ease.current ??= new SizeEase(axis);
  const last = useRef(shown);
  useLayoutEffect(() => {
    const el = region.current;
    if (!el || !ease.current) return;
    if (Object.is(last.current, shown)) ease.current.hold(el);
    else ease.current.change(el, true, options);
    last.current = shown;
  });
  return region;
}
