// @vitest-environment jsdom
// What moves when the rail rearranges (DESIGN.md: nothing pops in; FLOW-ORGANIZE-SESSIONS, step 4).

import { afterEach, describe, expect, it, vi } from "vitest";
import { dropAnimations, ended, fakeAnimations, motionSetting } from "./testing";
import { carry, placesOf, rearrange, shownTop } from ".";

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

// A tile the rail slides by its place, as one holding an open menu does, keeps that place while it slides even when its
// menu closes part-way; and the slid element holding keyboard focus, such as a renamed tile, stays in view (#480).
describe("a tile that slides while it holds focus or an open menu", () => {
  afterEach(() => {
    document.body.replaceChildren();
    dropAnimations();
    vi.unstubAllGlobals();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  /** A rail with one tile, moved `by` down since `before` was taken, and where each scroll into view asked to go. */
  function moved(reduce: boolean, holdsMenu: boolean) {
    motionSetting(reduce);
    const runs = fakeAnimations();
    const root = document.createElement("section");
    root.style.setProperty("--motion-settle", "300ms");
    root.style.setProperty("--motion-ease-in-out", "ease-in-out");
    document.body.append(root);
    const tile = document.createElement("li");
    tile.dataset.slide = "session:s1";
    const button = document.createElement("button");
    tile.append(button);
    if (holdsMenu) {
      const menu = document.createElement("div");
      menu.className = "menu";
      tile.append(menu);
    }
    root.append(tile);
    let top = 0;
    Object.defineProperty(tile, "offsetTop", { get: () => top });
    const scrolled: { el: Element; options: unknown }[] = [];
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      scrolled.push({ el: this, options });
    };
    const before = placesOf(root);
    top = 400;
    return { root, tile, button, runs, scrolled, before };
  }

  it("keeps the offset it slides by while it slides, so a menu closing part-way moves nothing, and lets it go at the end", async () => {
    const { root, tile, runs, before } = moved(false, true);
    rearrange(root, before);
    expect(runs.map((r) => r.keyframes)).toEqual([[{ top: "-400px" }, { top: "0" }]]);
    expect(tile.hasAttribute("data-sliding-top")).toBe(true);
    tile.querySelector(".menu")?.remove();
    expect(tile.hasAttribute("data-sliding-top")).toBe(true);
    runs[0]?.animation.finish();
    await ended();
    expect(tile.hasAttribute("data-sliding-top")).toBe(false);
  });

  it("slides one without a menu by a transform, marking nothing", () => {
    const { root, tile, runs, before } = moved(false, false);
    rearrange(root, before);
    expect(runs.map((r) => r.keyframes)).toEqual([[{ transform: "translateY(-400px)" }, { transform: "none" }]]);
    expect(tile.hasAttribute("data-sliding-top")).toBe(false);
  });

  it("scrolls the slid element holding focus into view as it slides", () => {
    const { root, tile, button, scrolled, before } = moved(false, false);
    button.focus();
    rearrange(root, before);
    expect(scrolled).toEqual([{ el: tile, options: { block: "nearest", behavior: "smooth" } }]);
  });

  it("scrolls none when focus is elsewhere", () => {
    const { root, scrolled, before } = moved(false, false);
    rearrange(root, before);
    expect(scrolled).toEqual([]);
  });

  it("with reduced motion, slides nothing but still puts the focused element in view, at once", () => {
    const { root, tile, button, runs, scrolled, before } = moved(true, false);
    button.focus();
    rearrange(root, before);
    expect(runs).toEqual([]);
    expect(scrolled).toEqual([{ el: tile, options: { block: "nearest", behavior: "instant" } }]);
  });
});

describe("the composer's column carried to the foot by a new session's first send (COMPOSER.md, The first send)", () => {
  afterEach(() => {
    dropAnimations();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  /** A column whose layout puts it at `top`, a carry under way moving where it shows by its transform. */
  function column(top: { layout: number }, runs: ReturnType<typeof fakeAnimations>) {
    const el = document.createElement("div");
    el.style.setProperty("--motion-slow", "400ms");
    el.style.setProperty("--motion-ease-out", "ease-out");
    document.body.append(el);
    el.getBoundingClientRect = () => {
      // A carry still running shows it its first keyframe's offset away, less the share of its time gone (linear here).
      const going = runs.find((r) => r.el === el && r.state === "running");
      const offset = going ? parseFloat(String(going.keyframes[0]?.transform).replace("translateY(", "")) : 0;
      const by = going ? offset * (1 - going.currentTime / Number(going.options.duration)) : 0;
      return { top: top.layout + by } as DOMRect;
    };
    return el;
  }

  it("slides from where it showed to its place over motion-slow with motion-ease-out, by a transform", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const top = { layout: 200 };
    const el = column(top, runs);
    const from = shownTop(el);
    top.layout = 560;
    carry(el, from);
    expect(runs.map((r) => [r.keyframes, r.options])).toEqual([
      [[{ transform: "translateY(-360px)" }, { transform: "none" }], { duration: 400, easing: "ease-out" }],
    ]);
  });

  it("cut short, goes back from where it has got to, the first carry given way", () => {
    motionSetting(false);
    const runs = fakeAnimations();
    const top = { layout: 200 };
    const el = column(top, runs);
    let from = shownTop(el);
    top.layout = 560;
    carry(el, from);
    // Half its time gone, the start fails: taken just before the commit that moves it back, where it shows, the
    // carry under way included.
    runs[0]!.animation.currentTime = 200;
    from = shownTop(el);
    expect(from).toBe(380);
    top.layout = 200;
    carry(el, from);
    expect(runs[0]!.state).toBe("canceled");
    expect(runs[1]!.keyframes).toEqual([{ transform: "translateY(180px)" }, { transform: "none" }]);
  });

  it("with reduced motion, is in its place at once", () => {
    motionSetting(true);
    const runs = fakeAnimations();
    const top = { layout: 200 };
    const el = column(top, runs);
    const from = shownTop(el);
    top.layout = 560;
    carry(el, from);
    expect(runs).toEqual([]);
  });
});
