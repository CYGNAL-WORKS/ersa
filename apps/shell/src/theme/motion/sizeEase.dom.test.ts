// @vitest-environment jsdom
// Size ease (docs/design/DESIGN.md, Motion: Resize): a region eases on either axis from the size it had to the size it
// has over motion-settle with motion-ease-out; a running ease toward the same size goes on, one toward another starts
// from where it has got to; growth is marked for clipping and shrinking is not; a region that closes to nothing is let
// go once it has closed, however its ease ends; and with reduced motion the new size is taken at once.

import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SizeEase, useSizeEase } from "./sizeEase";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "./testing";

/** An element whose size reads `size.now` on both axes. */
function region() {
  const el = document.createElement("div");
  document.body.append(el);
  const size = { now: 0 };
  el.getBoundingClientRect = () => ({ height: size.now, width: size.now }) as DOMRect;
  return { el, size };
}

const timing = { duration: 260, easing: "ease-out" };

beforeEach(() => {
  document.documentElement.style.setProperty("--motion-settle", "260ms");
  document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
});
afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
  dropAnimations();
  vi.unstubAllGlobals();
});

describe("an ease toward a size", () => {
  it("eases from the last height to the new one over motion-settle, marking growth for clipping until it ends", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el } = region();
    const ease = new SizeEase();
    ease.change(el, true, { to: 0, clipGrowth: true });
    ease.change(el, true, { to: 58, clipGrowth: true });
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ height: "0px" }, { height: "58px" }], timing]]);
    expect(el.dataset.easing).toBe("");
    runs[0]!.animation.finish();
    await ended();
    expect(el.dataset.easing).toBeUndefined();
  });

  it("measures the new size when not given it, and eases from the size held when nothing changed", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el, size } = region();
    const ease = new SizeEase();
    size.now = 40;
    ease.hold(el);
    size.now = 90;
    ease.change(el);
    expect(runs.map((r) => r.keyframes)).toEqual([[{ height: "40px" }, { height: "90px" }]]);
  });

  it("goes on with a running ease toward the same size, and starts afresh from where it got to for another", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el, size } = region();
    const ease = new SizeEase();
    ease.change(el, true, { to: 0 });
    ease.change(el, true, { to: 58 });
    ease.change(el, true, { to: 58 });
    expect(runs).toHaveLength(1);
    size.now = 30;
    ease.change(el, true, { to: 83 });
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ height: "30px" }, { height: "83px" }]);
  });

  it("does not mark a shrinking region, so what overflows it upward stays in view", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el } = region();
    const ease = new SizeEase();
    ease.change(el, true, { to: 58 });
    ease.change(el, true, { to: 0, clipGrowth: true });
    expect(runs.map((r) => r.keyframes)).toEqual([[{ height: "58px" }, { height: "0px" }]]);
    expect(el.dataset.easing).toBeUndefined();
  });

  it("marks a shrinking region too when asked, for one that closes as what it held leaves", () => {
    motionSetting(false);
    fakeAnimations();
    const { el } = region();
    const ease = new SizeEase();
    ease.change(el, true, { to: 58 });
    ease.change(el, true, { to: 0, clipGrowth: true, clipShrink: true });
    expect(el.dataset.easing).toBe("");
  });

  it("takes the new size at once with reduced motion", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const { el } = region();
    const ease = new SizeEase();
    ease.change(el, true, { to: 0, clipGrowth: true });
    ease.change(el, true, { to: 58, clipGrowth: true });
    expect(runs).toHaveLength(0);
    expect(el.dataset.easing).toBeUndefined();
  });

  it("eases a width, from a size its caller gives, keeping what it holds at the larger size until it ends", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el, size } = region();
    const steady = document.createElement("div");
    const ease = new SizeEase("width");
    size.now = 320;
    ease.change(el, true, { from: 0, steady });
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ width: "0px" }, { width: "320px" }], timing]]);
    expect(steady.style.minWidth).toBe("320px");
    expect(steady.style.minHeight).toBe("");
    runs[0]!.animation.finish();
    await ended();
    expect(steady.style.minWidth).toBe("");
  });
});

describe("a region that closes to nothing", () => {
  it("is held at nothing once its ease ends, and let go then", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el } = region();
    const closed = vi.fn();
    new SizeEase("width").change(el, true, { from: 320, to: 0, onClosed: closed });
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ width: "320px" }, { width: "0px" }], { ...timing, fill: "forwards" }]]);
    expect(closed).not.toHaveBeenCalled();
    runs[0]!.animation.finish();
    await ended();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("is let go when something else cancels its ease, as when it finishes", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el } = region();
    const closed = vi.fn();
    new SizeEase().change(el, true, { from: 58, to: 0, onClosed: closed });
    runs[0]!.animation.cancel();
    await ended();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("is let go at once with reduced motion, or when it doesn't ease", () => {
    const runs = fakeAnimations();
    const { el } = region();
    const closed = vi.fn();
    motionSetting(true);
    new SizeEase().change(el, true, { from: 58, to: 0, onClosed: closed });
    motionSetting(false);
    new SizeEase().change(el, false, { from: 58, to: 0, onClosed: closed });
    expect(runs).toHaveLength(0);
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it("opens again from nothing when it is asked to just after it closed, before its owner let it go", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el, size } = region();
    const ease = new SizeEase("width");
    ease.change(el, true, { from: 320, to: 0, onClosed: () => {} });
    runs[0]!.animation.finish();
    await ended();
    // Its close, held at nothing, is let go before the new size is measured.
    runs[0]!.el.getBoundingClientRect = () => ({ width: runs[0]!.state === "canceled" ? size.now : 0 }) as DOMRect;
    size.now = 320;
    ease.change(el, true, { from: 0 });
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ width: "0px" }, { width: "320px" }]);
  });

  it("isn't let go when it opens again part-way, which starts from where it has got to", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { el, size } = region();
    const closed = vi.fn();
    const ease = new SizeEase("width");
    ease.change(el, true, { from: 320, to: 0, onClosed: closed });
    size.now = 120;
    ease.change(el, true, { to: 320 });
    await ended();
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ width: "120px" }, { width: "320px" }]);
    expect(runs[1]!.options).toEqual(timing);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe("a region kept in the page whose stylesheet gives its size", () => {
  /** A region whose size is 58 while open and nothing while closed, as its stylesheet would give it. */
  function Folding({ open }: { open: boolean }) {
    const ref = useSizeEase<HTMLDivElement>(open);
    return createElement("div", { ref, "data-open": open || undefined });
  }
  const sized = () => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { height: this.hasAttribute("data-open") ? 58 : 0, width: 0 } as DOMRect;
    };
  };
  const plain = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = plain;
    cleanup();
  });

  it("draws itself first at its size, then eases each way as it opens and closes, letting go once each ends", async () => {
    motionSetting(false);
    sized();
    const runs = fakeAnimations();
    const { rerender, container } = render(createElement(Folding, { open: false }));
    expect(runs).toHaveLength(0);
    rerender(createElement(Folding, { open: true }));
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ height: "0px" }, { height: "58px" }], timing]]);
    runs[0]!.animation.finish();
    await ended();
    rerender(createElement(Folding, { open: true }));
    expect(runs).toHaveLength(1);
    rerender(createElement(Folding, { open: false }));
    expect(runs[1]!.keyframes).toEqual([{ height: "58px" }, { height: "0px" }]);
    runs[1]!.animation.finish();
    await ended();
    const el = container.firstElementChild as HTMLElement;
    // Nothing of the ease is left: the stylesheet's size rules again.
    expect([el.getAttribute("style"), el.dataset.easing]).toEqual([null, undefined]);
  });
});
