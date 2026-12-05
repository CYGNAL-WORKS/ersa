// @vitest-environment jsdom
// The one place the motion module starts an animation (docs/design/DESIGN.md, Motion: rules every kind keeps): a motion
// always ends, a cancel ends it as a finish does, reduced motion starts nothing and ends what runs, and the gallery can
// hold one part-way, where it stays.

import { afterEach, describe, expect, it, vi } from "vitest";
import { holdPartWay, play, reducedMotion, timingOf } from "./play";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "./testing";

const fade = [{ opacity: 1 }, { opacity: 0 }];
const timing = { duration: 160, easing: "ease-out" };

function element() {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
  dropAnimations();
  vi.unstubAllGlobals();
});

describe("the one predicate for reduced motion", () => {
  it("is on when the system asks for it, and where the window can't say, and off otherwise", () => {
    expect(reducedMotion()).toBe(true);
    motionSetting(true);
    expect(reducedMotion()).toBe(true);
    motionSetting(false);
    expect(reducedMotion()).toBe(false);
  });
});

describe("a motion's timing, read from its tokens", () => {
  it("reads a duration in milliseconds or seconds and an easing, and gives nothing when either is missing", () => {
    const el = element();
    document.documentElement.style.setProperty("--motion-settle", "260ms");
    document.documentElement.style.setProperty("--motion-slow", "0.3s");
    document.documentElement.style.setProperty("--motion-ease-out", " cubic-bezier(0, 0, 0.2, 1) ");
    expect(timingOf(el, "--motion-settle", "--motion-ease-out")).toEqual({ duration: 260, easing: "cubic-bezier(0, 0, 0.2, 1)" });
    expect(timingOf(el, "--motion-slow", "--motion-ease-out")).toEqual({ duration: 300, easing: "cubic-bezier(0, 0, 0.2, 1)" });
    expect(timingOf(el, "--motion-quick", "--motion-ease-out")).toBeUndefined();
    expect(timingOf(el, "--motion-settle", "--motion-ease-in-out")).toBeUndefined();
  });
});

describe("a motion started through the module", () => {
  it("is a Web Animation with the keyframes and timing it was given", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const el = element();
    play(el, fade, timing);
    expect(runs.map((r) => [r.el, r.keyframes, r.options])).toEqual([[el, fade, timing]]);
    // Ended, so the module is left with nothing running for the next test.
    runs[0]!.animation.finish();
    await ended();
  });

  it("ends once when it finishes", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const end = vi.fn();
    play(element(), fade, timing, end);
    expect(end).not.toHaveBeenCalled();
    runs[0]!.animation.finish();
    runs[0]!.animation.cancel();
    await ended();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("ends as a finished one does when something else cancels it", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const end = vi.fn();
    play(element(), fade, timing, end);
    runs[0]!.animation.cancel();
    await ended();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("doesn't end when a motion taking over from where it is supersedes it", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const end = vi.fn();
    play(element(), fade, timing, end)?.supersede();
    await ended();
    expect(runs[0]!.state).toBe("canceled");
    expect(end).not.toHaveBeenCalled();
  });

  it("starts nothing and ends at once with reduced motion, where the window can't say, without animate, or without its tokens", () => {
    const runs = fakeAnimations();
    const ends = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    motionSetting(true);
    expect(play(element(), fade, timing, ends[0])).toBeUndefined();
    vi.unstubAllGlobals();
    expect(play(element(), fade, timing, ends[1])).toBeUndefined();
    motionSetting(false);
    expect(play(element(), fade, undefined, ends[2])).toBeUndefined();
    dropAnimations();
    expect(play(element(), fade, timing, ends[3])).toBeUndefined();
    expect(runs).toEqual([]);
    for (const end of ends) expect(end).toHaveBeenCalledTimes(1);
  });

  it("finishes at once, and ends, when reduced motion is turned on part-way, and stops listening once nothing runs", async () => {
    const setting = motionSetting(false);
    const runs = fakeAnimations();
    const end = vi.fn();
    play(element(), fade, timing, end);
    play(element(), fade, timing);
    expect(setting.listeners.size).toBe(1);
    setting.turn(true);
    expect(runs.map((r) => r.state)).toEqual(["finished", "finished"]);
    await ended();
    expect(end).toHaveBeenCalledTimes(1);
    expect(setting.listeners.size).toBe(0);
  });
});

describe("the gallery's hold", () => {
  it("pauses each motion part-way, keeps the value it gives each property it moves, and leaves it unended, so what was leaving stays", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const root = element();
    const end = vi.fn();
    play(root, [{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "0 4px" }], timing, end);
    root.getAnimations = () => runs.map((r) => r.animation);
    // jsdom computes no animation: what the browser would give a quarter of the way stands in.
    const partWay: Record<string, string> = { opacity: "0.75", translate: "0px 1px" };
    vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ getPropertyValue: (name: string) => partWay[name] ?? "" }) as CSSStyleDeclaration);
    holdPartWay(root, 1 / 4);
    await ended();
    expect(runs[0]).toMatchObject({ currentTime: 40, state: "canceled" });
    expect([root.style.opacity, root.style.translate]).toEqual(["0.75", "0px 1px"]);
    expect(end).not.toHaveBeenCalled();
  });

  it("keeps a CSS transition's value where it was held, not its end", () => {
    const root = element();
    const transition = { transitionProperty: "display", effect: { getComputedTiming: () => ({ duration: 200 }), target: root }, pause: vi.fn(), cancel: vi.fn(), currentTime: 0 };
    root.getAnimations = () => [transition as unknown as Animation];
    vi.spyOn(window, "getComputedStyle").mockImplementation(() => ({ getPropertyValue: (name: string) => (name === "display" ? "block" : "") }) as CSSStyleDeclaration);
    holdPartWay(root, 1 / 4);
    expect(transition.currentTime).toBe(50);
    expect(root.style.display).toBe("block");
    expect(transition.cancel).toHaveBeenCalled();
  });
});
