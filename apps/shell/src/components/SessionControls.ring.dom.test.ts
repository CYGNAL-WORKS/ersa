// @vitest-environment jsdom
// The context ring's arrival in the session controls (docs/design/COMPOSER.md, The context ring; LAY-SHELL, Context):
// at a session's first reading it fades in as the chips before it slide aside, over motion-quick with motion-ease-out;
// a session drawn with a reading shows it at once, and with reduced motion nothing moves. A design rule, so no
// requirement IDs. jsdom lays nothing out, so the ring's width and the row's gap are given.

import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendInfo, Project } from "../protocol/core-api.gen";
import { dropAnimations, fakeAnimations, motionSetting } from "../theme/motion/testing";
import { SessionControls } from "./SessionControls";

const host = { id: "local", name: "DESKTOP", platform: "windows" as const };
const project: Project = { id: "p1", host_id: "local", name: "ersa", path: "D:/code/ersa", vcs: "git", trusted: true } as Project;
const backend: BackendInfo = {
  name: "claude-code",
  label: "Claude Code",
  status: "available",
  version: "2.1.0",
  tested: { min: "", max: "" },
  models: [{ id: "opus", label: "Opus", default: false }],
  efforts: [],
  permission_modes: [{ id: "default", label: "Manual", default: true }],
};
const controls = (used: number | undefined) =>
  createElement(SessionControls, {
    hosts: [host],
    localHostId: "local",
    projects: [project],
    backends: [backend],
    values: { host_id: "local", project_id: "p1", workspace: "isolated", backend: "claude-code", model: "opus", permission_mode: "default" },
    onChoose: () => {},
    readOnly: true,
    changeable: true,
    used,
  });

describe("the context ring's first reading", () => {
  beforeEach(() => {
    document.documentElement.style.setProperty("--motion-quick", "120ms");
    document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
    // The ring 40 pixels wide, the row's gap 4.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("context-ring") ? 40 : 0;
    });
    // The motion tokens as the root sets them, and the trailing group's gap.
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      const root = document.documentElement.style;
      return {
        columnGap: (el as HTMLElement).classList?.contains("session-controls-how") ? "4px" : "",
        getPropertyValue: (name: string) => root.getPropertyValue(name),
      } as unknown as CSSStyleDeclaration;
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    dropAnimations();
    document.documentElement.removeAttribute("style");
  });

  it("fades the ring in and slides the chips before it aside by its width and the gap", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender, container } = render(controls(undefined));
    // No ring, and no room kept for it.
    expect(container.querySelector(".context-ring")).toBeNull();
    rerender(controls(0.42));
    const ring = container.querySelector<HTMLElement>(".session-controls-how > .context-ring");
    expect(ring).not.toBeNull();
    const fade = runs.find((r) => r.el === ring);
    expect([fade?.keyframes, fade?.options]).toEqual([[{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out" }]);
    const chips = [...(container.querySelector(".session-controls-how")?.children ?? [])].filter((el) => el !== ring && el.classList.contains("chip-root"));
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      const slide = runs.find((r) => r.el === chip);
      expect([slide?.keyframes, slide?.options]).toEqual([[{ transform: "translateX(44px)" }, { transform: "none" }], { duration: 120, easing: "ease-out" }]);
    }
  });

  it("shows a reading the session is drawn with at once, sliding nothing", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { container } = render(controls(0.42));
    expect(container.querySelector(".context-ring")).not.toBeNull();
    expect(runs).toEqual([]);
  });

  it("moves nothing with reduced motion", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const { rerender, container } = render(controls(undefined));
    rerender(controls(0.42));
    expect(container.querySelector(".context-ring")).not.toBeNull();
    expect(runs).toEqual([]);
  });
});
