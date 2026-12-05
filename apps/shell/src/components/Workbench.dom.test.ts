// @vitest-environment jsdom
// The workbench's width eases as it opens and closes through the motion module's size ease (docs/design/DESIGN.md,
// Motion: Resize; WORKBENCH.md): it grows from nothing, closes to nothing and goes once it has closed, its pane held at
// its full width meanwhile, and with reduced motion it comes and goes at once.

import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Workbench } from "./Workbench";

const props = { width: undefined, onResize: () => {}, onClose: () => {}, focusAfterClose: () => undefined };
const bench = (open: boolean) => createElement(Workbench, { ...props, open }, "Raw log");
const aside = () => document.querySelector<HTMLElement>(".workbench");
const pane = () => document.querySelector<HTMLElement>(".workbench-pane")!;
let partWay: number[] = [];

beforeEach(() => {
  document.documentElement.style.setProperty("--motion-settle", "260ms");
  document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  // jsdom lays nothing out: the workbench is drawn 320 wide, unless a test says how wide an ease has left it.
  partWay = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: this.classList.contains("workbench") ? (partWay.shift() ?? 320) : 1000, height: 0 } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  dropAnimations();
  document.documentElement.removeAttribute("style");
});

describe("the workbench's width as it opens and closes", () => {
  it("grows from nothing over motion-settle with motion-ease-out, its pane held at its full width until it has grown", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    render(bench(true));
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ width: "0px" }, { width: "320px" }], { duration: 260, easing: "ease-out" }]]);
    expect(pane().style.minWidth).toBe("320px");
    await act(async () => {
      runs[0]!.animation.finish();
      await ended();
    });
    expect(pane().style.minWidth).toBe("");
  });

  it("closes to nothing, out of reach while it does, and goes once it has closed", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Workbench, { ...props, open: true, eases: false }, "Raw log"));
    rerender(createElement(Workbench, { ...props, open: false }, "Raw log"));
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([[[{ width: "320px" }, { width: "0px" }], { duration: 260, easing: "ease-out", fill: "forwards" }]]);
    expect(aside()?.hasAttribute("inert")).toBe(true);
    await act(async () => {
      runs[0]!.animation.finish();
      await ended();
    });
    expect(aside()).toBeNull();
  });

  it("stays when it opens again part-way through closing, growing from where it has got to", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Workbench, { ...props, open: true, eases: false }, "Raw log"));
    rerender(bench(false));
    // A third of the way closed.
    partWay = [210];
    rerender(bench(true));
    await act(async () => {
      await ended();
    });
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ width: "210px" }, { width: "320px" }]);
    expect(aside()).not.toBeNull();
    expect(aside()?.hasAttribute("inert")).toBe(false);
  });

  it("opens from nothing when chosen again just as its close ends, before it has gone", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Workbench, { ...props, open: true, eases: false }, "Raw log"));
    rerender(bench(false));
    // Its close ending and the user opening it again reach React in one batch: it is never taken away.
    await act(async () => {
      runs[0]!.animation.finish();
      await ended();
      rerender(bench(true));
    });
    expect(aside()).not.toBeNull();
    expect(aside()?.hasAttribute("inert")).toBe(false);
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ width: "0px" }, { width: "320px" }]);
  });

  it("comes and goes at once with reduced motion", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const { rerender } = render(bench(true));
    expect(aside()).not.toBeNull();
    rerender(bench(false));
    expect(aside()).toBeNull();
    expect(runs).toEqual([]);
  });
});
