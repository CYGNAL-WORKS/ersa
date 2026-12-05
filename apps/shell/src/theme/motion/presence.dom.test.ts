// @vitest-environment jsdom
// Presence (docs/design/DESIGN.md, Motion: Exit and Crossfade): what React removes stays where it was, out of reach and
// hidden from assistive technology, while it plays its enter back, then goes; a cancel or reduced motion ends it as a
// finish does; one that comes back while leaving turns around from where it is; its owner can read that it is leaving;
// and the gallery's hold keeps it drawn.

import { act, cleanup, render } from "@testing-library/react";
import { createElement, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdPartWay } from "./play";
import { type Exit, Presence, usePresence } from "./presence";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "./testing";

const fade: Exit = { motion: "fade", duration: "--motion-quick" };

/** An owner of one slot: draws the note it is given while it is there and while it leaves, saying whether it leaves. */
function Owner({ note, exit = fade }: { note: string | undefined; exit?: Exit }) {
  const { shown, leaving, ref } = usePresence(note, exit);
  return createElement("div", { "data-testid": "owner", "data-leaving": leaving || undefined }, shown === undefined ? null : createElement("p", { ref }, shown));
}

const owner = () => document.querySelector<HTMLElement>('[data-testid="owner"]')!;
const note = () => owner().querySelector("p");
/** Ends a run as the browser would, and lets what waits on its end go on. */
const end = (run: { animation: Animation }, how: "finish" | "cancel" = "finish") => act(async () => {
  run.animation[how]();
  await ended();
});

beforeEach(() => {
  document.documentElement.style.setProperty("--motion-quick", "120ms");
  document.documentElement.style.setProperty("--motion-settle", "260ms");
  document.documentElement.style.setProperty("--motion-ease-out", "ease-out");
  document.documentElement.style.setProperty("--space-xs", "4px");
  document.documentElement.style.setProperty("--space-md", "12px");
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("style");
  dropAnimations();
  vi.unstubAllGlobals();
});

describe("one thing leaving", () => {
  it("stays where it was, out of reach and hidden from assistive technology, while it fades out over its duration", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in to Claude Code" }));
    const was = note();
    expect(runs).toEqual([]);
    rerender(createElement(Owner, { note: undefined }));
    expect(note()).toBe(was);
    expect(note()?.textContent).toBe("Sign in to Claude Code");
    expect(note()?.hasAttribute("inert")).toBe(true);
    expect(note()?.getAttribute("aria-hidden")).toBe("true");
    expect(owner().dataset.leaving).toBe("true");
    expect(runs.map((r) => [r.el, r.keyframes, r.options])).toEqual([[was, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", direction: "reverse", fill: "forwards" }]]);
  });

  it("goes once its exit finishes, and its owner reads that it has gone", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    await end(runs[0]!);
    expect(note()).toBeNull();
    expect(owner().dataset.leaving).toBeUndefined();
  });

  it("goes when something else cancels its exit, as when it finishes", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    await end(runs[0]!, "cancel");
    expect(note()).toBeNull();
  });

  it("goes at once, playing nothing, with reduced motion", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    expect(note()).toBeNull();
    expect(owner().dataset.leaving).toBeUndefined();
    expect(runs).toEqual([]);
  });

  it("goes at once, and ends its exit, when reduced motion is turned on part-way", async () => {
    const setting = motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    await act(async () => {
      setting.turn(true);
      await ended();
    });
    expect(runs[0]!.state).toBe("finished");
    expect(note()).toBeNull();
  });

  it("turns around from where it is when it comes back while leaving, in reach again, showing what it now says", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    const was = note();
    rerender(createElement(Owner, { note: undefined }));
    rerender(createElement(Owner, { note: "Signing in…" }));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.playbackRate).toBe(-1);
    expect(note()).toBe(was);
    expect(note()?.textContent).toBe("Signing in…");
    expect(note()?.hasAttribute("inert")).toBe(false);
    expect(note()?.hasAttribute("aria-hidden")).toBe(false);
    expect(owner().dataset.leaving).toBeUndefined();
    // Back where it started, its exit ends and is let go, so it holds nothing; the note stays.
    await end(runs[0]!);
    expect(runs[0]!.state).toBe("canceled");
    expect(note()?.textContent).toBe("Signing in…");
  });

  it("is in reach and shown again when it comes back after its exit ended but before React took it away", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    const was = note();
    rerender(createElement(Owner, { note: undefined }));
    // The exit's end and the value coming back reach React in one batch: the element is never taken away.
    await act(async () => {
      runs[0]!.animation.finish();
      await ended();
      rerender(createElement(Owner, { note: "Signing in…" }));
    });
    expect(note()).toBe(was);
    expect(note()?.textContent).toBe("Signing in…");
    expect(note()?.hasAttribute("inert")).toBe(false);
    expect(note()?.hasAttribute("aria-hidden")).toBe(false);
    // Its exit, held at its end, is let go, so nothing keeps it transparent.
    expect(runs[0]!.state).toBe("canceled");
    // And it leaves again as it did the first time.
    rerender(createElement(Owner, { note: undefined }));
    expect(runs).toHaveLength(2);
    expect(note()?.hasAttribute("inert")).toBe(true);
    await end(runs[1]!);
    expect(note()).toBeNull();
  });

  it("turns again toward going when it leaves again while turning back, and goes once that ends", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    rerender(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.playbackRate).toBe(1);
    expect(note()?.hasAttribute("inert")).toBe(true);
    await end(runs[0]!);
    expect(note()).toBeNull();
  });

  it("stays drawn where the gallery holds its exit", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Owner, { note: "Sign in" }));
    rerender(createElement(Owner, { note: undefined }));
    owner().getAnimations = () => runs.map((r) => r.animation);
    await act(async () => {
      holdPartWay(owner(), 1 / 4);
      await ended();
    });
    expect(runs[0]).toMatchObject({ state: "canceled", committed: true, currentTime: 30 });
    expect(note()?.hasAttribute("inert")).toBe(true);
  });

  it("plays arrive back: a fade while it moves space-xs toward the side it came from, or space-md where asked", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const exits: Exit[] = [
      { motion: "arrive", from: "above", duration: "--motion-settle" },
      { motion: "arrive", from: "below", duration: "--motion-settle" },
      { motion: "arrive", from: "start", by: "--space-md", duration: "--motion-settle" },
      { motion: "arrive", from: "end", duration: "--motion-settle" },
    ];
    for (const exit of exits) {
      const { rerender, unmount } = render(createElement(Owner, { note: "Request", exit }));
      rerender(createElement(Owner, { note: undefined, exit }));
      unmount();
    }
    const offsets = ["translateY(-4px)", "translateY(4px)", "translateX(-12px)", "translateX(4px)"];
    expect(runs.map((r) => r.keyframes)).toEqual(offsets.map((transform) => [{ opacity: 0, transform }, { opacity: 1, transform: "none" }]));
    expect(runs.map((r) => [r.options.duration, r.options.direction])).toEqual(Array(4).fill([260, "reverse"]));
  });
});

describe("keyed children", () => {
  const words = (text: string) => createElement("span", { key: text, className: "words" }, text);
  const shown = () => [...document.querySelectorAll<HTMLElement>(".words")].map((el) => [el.textContent, el.hasAttribute("inert")]);

  it("crossfade: the old words leave while the new ones are drawn, then go", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Presence, { exit: fade }, words("Sign in")));
    rerender(createElement(Presence, { exit: fade }, words("Signing in…")));
    expect(shown()).toEqual([
      ["Sign in", true],
      ["Signing in…", false],
    ]);
    expect(runs.map((r) => r.el.textContent)).toEqual(["Sign in"]);
    await end(runs[0]!);
    expect(shown()).toEqual([["Signing in…", false]]);
  });

  it("a list: a removed item keeps its place among the others until it has gone, and can come back", async () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const list = (...names: string[]) => createElement(Presence, { exit: fade }, ...names.map(words));
    const { rerender } = render(list("a.png", "b.png", "c.png"));
    rerender(list("a.png", "c.png"));
    expect(shown()).toEqual([
      ["a.png", false],
      ["b.png", true],
      ["c.png", false],
    ]);
    rerender(list("a.png", "b.png", "c.png"));
    expect(shown().map(([, inert]) => inert)).toEqual([false, false, false]);
    rerender(list("a.png", "c.png"));
    await end(runs[0]!);
    expect(shown()).toEqual([
      ["a.png", false],
      ["c.png", false],
    ]);
    // Gone, it comes back as new.
    rerender(list("a.png", "b.png", "c.png"));
    expect(shown().map(([name]) => name)).toEqual(["a.png", "b.png", "c.png"]);
  });

  it("keeps a child's own ref", () => {
    motionSetting(false);
    fakeAnimations();
    const own = createRef<HTMLSpanElement>();
    render(createElement(Presence, { exit: fade }, createElement("span", { key: "k", ref: own }, "k")));
    expect(own.current?.textContent).toBe("k");
  });

  it("goes at once with reduced motion", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const { rerender } = render(createElement(Presence, { exit: fade }, words("Sign in")));
    rerender(createElement(Presence, { exit: fade }, words("Signing in…")));
    expect(shown()).toEqual([["Signing in…", false]]);
    expect(runs).toEqual([]);
  });
});
