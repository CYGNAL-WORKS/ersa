// Stand-ins for the motion module's DOM tests: jsdom has no Web Animations and no media queries, so the tests give it
// animations they finish, cancel and turn around by hand, and a reduced-motion setting they can turn on part-way.

import { vi } from "vitest";

/** One animation the stand-in started, with how it was started and what has happened to it since. */
export interface FakeRun {
  el: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  state: "running" | "paused" | "finished" | "canceled";
  playbackRate: number;
  currentTime: number;
  animation: Animation;
}

// Every run the stand-in started, across tests, so one a test leaves going can be ended after it.
const started: FakeRun[] = [];

/** Gives every element an `animate` that records each run; a run ends only when a test ends it. */
export function fakeAnimations(): FakeRun[] {
  const runs: FakeRun[] = [];
  // On every element, as a browser has it: an icon's SVG animates too.
  Element.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    let resolve = () => {};
    let reject = () => {};
    const finished = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = () => no(new DOMException("", "AbortError"));
    });
    // Nothing need wait on it for its rejection to be handled.
    finished.catch(() => {});
    const over = () => run.state === "finished" || run.state === "canceled";
    const animation = {
      finished,
      effect: { getComputedTiming: () => ({ duration: options.duration }), getKeyframes: () => keyframes, target: this },
      finish: () => {
        if (over()) return;
        run.state = "finished";
        resolve();
      },
      // Canceling a finished run lets go of what its fill holds; only a running one's end is a rejection.
      cancel: () => {
        if (run.state === "canceled") return;
        const finishedAlready = run.state === "finished";
        run.state = "canceled";
        if (!finishedAlready) reject();
      },
      reverse: () => {
        run.playbackRate *= -1;
      },
      pause: () => {
        run.state = "paused";
      },
      set currentTime(time: number) {
        run.currentTime = time;
      },
      get currentTime() {
        return run.currentTime;
      },
    } as unknown as Animation;
    const run: FakeRun = { el: this, keyframes, options, state: "running", playbackRate: 1, currentTime: 0, animation };
    runs.push(run);
    started.push(run);
    return animation;
  } as never;
  return runs;
}

/**
 * Takes the stand-in `animate` away again, and ends each run a test left going, so the motion module is left with
 * nothing running, and listening to no test's reduced-motion setting, when the next test starts.
 */
export function dropAnimations(): void {
  delete (Element.prototype as { animate?: unknown }).animate;
  for (const run of started.splice(0)) if (run.state === "running" || run.state === "paused") run.animation.cancel();
}

/** A reduced-motion setting, on or off, that a test can turn as the user would part-way through. */
export function motionSetting(reduce: boolean) {
  const listeners = new Set<() => void>();
  let on = reduce;
  const query = {
    get matches() {
      return on;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", (text: string) => (text.includes("reduce") ? query : { matches: false }));
  return {
    listeners,
    /** Turns reduced motion on or off, telling whoever listens. */
    turn(reduced: boolean) {
      on = reduced;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Lets what waits on a run's end go on: its end comes a promise after it. */
export const ended = () => new Promise<void>((done) => setTimeout(done));
