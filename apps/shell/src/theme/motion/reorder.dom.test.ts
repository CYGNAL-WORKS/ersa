// @vitest-environment jsdom
// What moves when the rail rearranges (DESIGN.md: nothing pops in; FLOW-ORGANIZE-SESSIONS, step 4).

import { afterEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, fakeAnimations, motionSetting } from "./testing";
import { placesOf, rearrange } from ".";

/** Records each animation on `el`; its `finish` ends the animation as the browser would. */
function animated(el: HTMLElement) {
  const runs: { frames: Keyframe[]; finish: () => void }[] = [];
  el.animate = ((frames: Keyframe[]) => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    runs.push({ frames, finish: () => finish() });
    return { finished };
  }) as unknown as HTMLElement["animate"];
  return runs;
}

function marked(root: HTMLElement, mark: string) {
  const el = document.createElement("div");
  el.dataset.slide = mark;
  el.dataset.sessionId = mark;
  root.append(el);
  return { el, runs: animated(el) };
}

function rail() {
  // Motion on: with reduced motion, or where the window can't say, nothing moves.
  motionSetting(false);
  const root = document.createElement("section");
  root.style.setProperty("--motion-settle", "300ms");
  root.style.setProperty("--motion-ease-in-out", "ease-in-out");
  document.body.append(root);
  return root;
}

describe("what the rail does as it rearranges", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("fades in what is new", () => {
    const root = rail();
    const before = placesOf(root);
    const { runs } = marked(root, "heading:today");
    rearrange(root, before);
    expect(runs.map((r) => r.frames)).toEqual([[{ opacity: 0 }, { opacity: 1 }]]);
  });

  it("fades out what has gone where it sat, out of reach and no longer marked, then takes it away", async () => {
    const root = rail();
    const { el, runs } = marked(root, "session:s1");
    const before = placesOf(root);
    el.remove();
    rearrange(root, before);
    expect(el.parentElement).toBe(root);
    expect(el.inert).toBe(true);
    expect(el.dataset.leaving).toBe("");
    expect(el.dataset.slide).toBeUndefined();
    expect(el.dataset.sessionId).toBeUndefined();
    expect(runs.map((r) => r.frames)).toEqual([[{ opacity: 1 }, { opacity: 0 }]]);
    runs[0]!.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(el.isConnected).toBe(false);
  });

  it("fades a heading among bare copies of the ancestors it left with, where it sat, then takes them all away", async () => {
    const root = rail();
    const group = document.createElement("div");
    group.className = "rail-project";
    group.dataset.collapsed = "true";
    root.append(group);
    const { el } = marked(group, "heading:p1");
    group.append(document.createElement("div"));
    Object.defineProperty(el, "offsetTop", { value: 120 });
    const before = placesOf(root);
    group.remove();
    // Every element here has it, as in a browser: the copies are made while the rail rearranges.
    const fades: Keyframe[][] = [];
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const prototype = HTMLElement.prototype as unknown as { animate?: unknown };
    prototype.animate = (frames: Keyframe[]) => (fades.push(frames), { finished });
    rearrange(root, before);
    delete prototype.animate;
    const ghost = el.parentElement as HTMLElement;
    expect(ghost.parentElement).toBe(root);
    expect(ghost).not.toBe(group);
    expect(ghost.className).toBe("rail-project");
    expect(ghost.dataset.collapsed).toBe("true");
    expect(ghost.dataset.leaving).toBe("");
    expect(ghost.inert).toBe(true);
    // A bare copy: the heading alone, whatever else its group held.
    expect([...ghost.children]).toEqual([el]);
    // The outermost is what is placed and faded.
    expect(ghost.style.top).toBe("120px");
    expect(el.style.top).toBe("");
    expect(fades).toEqual([[{ opacity: 1 }, { opacity: 0 }]]);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(root.children).toHaveLength(0);
  });

  it("does not fade what was folded out of sight", () => {
    const root = rail();
    const frame = document.createElement("div");
    frame.setAttribute("inert", "");
    root.append(frame);
    const { el, runs } = marked(frame, "session:s1");
    const before = placesOf(root);
    el.remove();
    rearrange(root, before);
    expect(el.isConnected).toBe(false);
    expect(runs).toEqual([]);
  });

  it("does neither with reduced motion on", () => {
    const root = rail();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { el, runs } = marked(root, "session:s1");
    const before = placesOf(root);
    el.remove();
    const added = marked(root, "heading:today");
    rearrange(root, before);
    expect(el.isConnected).toBe(false);
    expect(runs).toEqual([]);
    expect(added.runs).toEqual([]);
  });
});

describe("a line that slides to its place when another comes or goes", () => {
  afterEach(() => {
    document.body.replaceChildren();
    dropAnimations();
    vi.unstubAllGlobals();
  });

  it("slides from where it was over motion-quick with motion-ease-out, and lets one that has gone simply go", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const root = document.createElement("div");
    root.style.setProperty("--motion-quick", "150ms");
    root.style.setProperty("--motion-ease-out", "ease-out");
    document.body.append(root);
    const line = document.createElement("div");
    line.dataset.slide = "second";
    const gone = document.createElement("div");
    gone.dataset.slide = "first";
    root.append(gone, line);
    let top = 0;
    Object.defineProperty(line, "offsetTop", { get: () => top });
    const before = placesOf(root);
    gone.remove();
    top = 25;
    rearrange(root, before, "line");
    expect(runs.map((r) => [r.el, r.keyframes, r.options])).toEqual([
      [line, [{ transform: "translateY(-25px)" }, { transform: "none" }], { duration: 150, easing: "ease-out" }],
    ]);
    expect(gone.isConnected).toBe(false);
  });
});
