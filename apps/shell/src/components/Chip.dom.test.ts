// @vitest-environment jsdom
// A chip in a DOM (docs/design/COMPOSER.md, The session controls): a running session's chip while a change is on its way,
// and its list as it closes.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { Chip } from "./Chip";

afterEach(cleanup);

const options = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
];
type Props = Partial<Parameters<typeof Chip>[0]>;
const draw = (props: Props = {}) => createElement(Chip, { name: "Model", value: "opus", options, onChoose: () => {}, ...props });
const chip = () => screen.getByRole("button", { name: /^Model:/ });

describe("a chip whose change is on its way", () => {
  // verifies: FLOW-NEW-SESSION-R30
  it("keeps keyboard focus and its old value, and does not open until Core answers", () => {
    const chosen: string[] = [];
    const { rerender } = render(draw({ onChoose: (id) => chosen.push(id) }));
    act(() => chip().focus());
    fireEvent.keyDown(chip(), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: /Sonnet/ }));
    expect(chosen).toEqual(["sonnet"]);
    // The window keeps the old value until Core answers.
    rerender(draw({ waiting: true }));
    expect(document.activeElement).toBe(chip());
    expect(chip().getAttribute("aria-label")).toBe("Model: Opus");
    expect((chip() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(chip());
    fireEvent.keyDown(chip(), { key: "ArrowDown" });
    expect(screen.queryByRole("listbox")).toBeNull();
    // Core accepted: the new value, focus still on the chip.
    rerender(draw({ value: "sonnet" }));
    expect(chip().getAttribute("aria-label")).toBe("Model: Sonnet");
    expect(document.activeElement).toBe(chip());
  });

  it("tells the window each time it opens", () => {
    let opened = 0;
    render(draw({ onOpen: () => opened++ }));
    fireEvent.click(chip());
    expect(opened).toBe(1);
    // Closing is not opening.
    fireEvent.click(chip());
    expect(opened).toBe(1);
  });
});

// DESIGN.md, Motion: Exit; COMPOSER.md, A chip's list. The list leaves through the motion module's presence, playing
// its arrive back over motion-quick, while focus and the next keystroke have already moved on.
describe("a chip's list as it closes", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    document.documentElement.style.setProperty("--space-xs", "4px");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });
  const list = () => document.querySelector<HTMLElement>(".chip-list");
  const open = (reduce = false) => {
    const setting = motionSetting(reduce);
    const runs = fakeAnimations();
    render(draw());
    act(() => chip().focus());
    fireEvent.click(chip());
    return { setting, exits: () => runs.filter((r) => r.el.classList.contains("chip-list")) };
  };
  const arriveFrom = (offset: string) => [
    [{ opacity: 0, translate: offset }, { opacity: 1, translate: "0 0" }],
    { duration: 120, easing: "ease-out", direction: "reverse", fill: "forwards" },
  ];

  it("stays after a choice, out of reach, sliding back up to its chip as it fades, then goes; focus is on the chip at once", async () => {
    const { exits } = open();
    fireEvent.click(screen.getByRole("option", { name: /Sonnet/ }));
    expect(document.activeElement).toBe(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect([list()?.hasAttribute("inert"), list()?.getAttribute("aria-hidden")]).toEqual([true, "true"]);
    expect(exits().map((r) => [r.keyframes, r.options])).toEqual([arriveFrom("0 -4px")]);
    await act(async () => {
      exits()[0]!.animation.finish();
      await ended();
    });
    expect(list()).toBeNull();
  });

  it("one that opened above its chip slides back down to it", () => {
    // The list above its chip, as the window places it where there is no room beneath.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = this.classList.contains("chip-list") ? [0, 100] : [200, 230];
      return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
    });
    const { exits } = open();
    fireEvent.keyDown(screen.getByRole("option", { name: /Opus/ }), { key: "Escape" });
    expect(document.activeElement).toBe(chip());
    expect(exits().map((r) => [r.keyframes, r.options])).toEqual([arriveFrom("0 4px")]);
  });

  it("opened again part-way, turns around as one list, in reach, with focus in it", () => {
    const { exits } = open();
    fireEvent.keyDown(screen.getByRole("option", { name: /Opus/ }), { key: "Escape" });
    const leaving = list();
    fireEvent.click(chip());
    expect(document.querySelectorAll(".chip-list")).toHaveLength(1);
    expect(list()).toBe(leaving);
    expect(exits()[0]!.playbackRate).toBe(-1);
    expect([list()?.hasAttribute("inert"), list()?.hasAttribute("aria-hidden")]).toEqual([false, false]);
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /Opus/ }));
  });

  it("goes at once with reduced motion", () => {
    open(true);
    fireEvent.keyDown(screen.getByRole("option", { name: /Opus/ }), { key: "Escape" });
    expect(list()).toBeNull();
  });
});
