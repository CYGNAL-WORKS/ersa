import { expect, type Page, test } from "@playwright/test";
import { settled } from "./settled";

// DESIGN.md, Motion: the motion module's three primitives, presence, size ease and reorder, in the gallery's
// MotionPrimitives scenes. Each scene sets its motion off as it is drawn and holds it a quarter of the way, so the
// browser's own Web Animations are read part-way here; with reduced motion each starts nothing and its scene shows
// where it ends.

/** What each scene shows once drawn, read in the browser. */
async function scenes(page: Page) {
  await page.goto("/gallery.html?component=MotionPrimitives&theme=light");
  const section = page.locator('[data-component="MotionPrimitives"]');
  await settled(section);
  return section.evaluate((root) => {
    const scene = (label: string) => [...root.querySelectorAll("figure")].find((f) => f.querySelector("figcaption")?.textContent?.startsWith(label))!.querySelector<HTMLElement>(".motion-scene")!;
    const look = (el: HTMLElement | null | undefined) =>
      el ? { opacity: Number(getComputedStyle(el).opacity), transform: el.style.transform, inert: el.hasAttribute("inert"), hidden: el.getAttribute("aria-hidden") } : null;
    const region = (label: string, axis: "height" | "width") => {
      const el = scene(label).querySelector<HTMLElement>(".motion-scene-region")!;
      const inline = el.style[axis];
      const drawn = el.getBoundingClientRect()[axis];
      // The size its contents give it now, with the held size lifted for a moment.
      el.style[axis] = "";
      const natural = el.getBoundingClientRect()[axis];
      el.style[axis] = inline;
      return { inline, drawn, natural };
    };
    const tiles = scene("Reorder").querySelector(".motion-scene-tiles")!;
    return {
      running: root.getAnimations({ subtree: true }).length,
      fade: look(scene("Presence: a note fading").querySelector(".motion-scene-note")),
      arrive: look(scene("Presence: a note arriving").querySelector(".motion-scene-note")),
      words: [...scene("Presence: words").querySelectorAll<HTMLElement>(".motion-scene-words")].map((el) => ({ text: el.textContent, ...look(el) })),
      grows: region("Size ease: a region growing", "height"),
      narrows: region("Size ease: a region narrowing", "width"),
      tiles: [...tiles.querySelectorAll<HTMLElement>(":scope > li:not([data-leaving])")].map((el) => ({ title: el.textContent, transform: el.style.transform, opacity: Number(getComputedStyle(el).opacity) })),
      ghosts: [...tiles.querySelectorAll<HTMLElement>(":scope > [data-leaving]")].map((el) => ({ title: el.textContent, ...look(el) })),
    };
  });
}

const partWay = (opacity: number | undefined) => opacity !== undefined && opacity > 0 && opacity < 1;

test("each primitive's scene holds its motion part-way, with what is leaving still drawn, out of reach", async ({ page }) => {
  const seen = await scenes(page);
  // Held, nothing is left to play on: each was paused, kept as it was, and canceled.
  expect(seen.running).toBe(0);
  // Presence: the note stays where it was, out of reach and hidden from assistive technology, part-faded.
  expect(seen.fade).toMatchObject({ inert: true, hidden: "true" });
  expect(partWay(seen.fade?.opacity)).toBe(true);
  expect(seen.arrive).toMatchObject({ inert: true, hidden: "true" });
  expect(partWay(seen.arrive?.opacity)).toBe(true);
  expect(seen.arrive?.transform).toMatch(/^translateY\(\d/);
  // The crossfade: the old words leave in place while the new ones are drawn.
  expect(seen.words.map((w) => [w.text, w.inert])).toEqual([
    ["Sign in to Claude Code", true],
    ["Waiting for the browser…", false],
  ]);
  expect(partWay(seen.words[0]?.opacity)).toBe(true);
  // Size ease: each region is held between the size it had and the size it has.
  expect(seen.grows.inline).toMatch(/px$/);
  expect(seen.grows.drawn).toBeLessThan(seen.grows.natural);
  expect(seen.narrows.inline).toMatch(/px$/);
  expect(seen.narrows.drawn).toBeGreaterThan(seen.narrows.natural);
  // Reorder: the tiles are in their new order, each moved one still sliding there, the one the change brings fading in
  // at its place, and the one taken away fading out where it sat.
  expect(seen.tiles.map((t) => t.title)).toEqual(["Try the new parser", "Fix the flaky reconnect test", "Sketch the release notes", "Retire the old notes"]);
  const [parser, flaky, sketch, retire] = seen.tiles;
  for (const moved of [parser, flaky, retire]) expect(moved?.transform).toMatch(/^translateY\(-?\d/);
  expect(sketch?.transform).toBe("");
  expect(partWay(sketch?.opacity)).toBe(true);
  expect(seen.ghosts.map((g) => [g.title, g.inert, g.hidden])).toEqual([["Port the runner", true, "true"]]);
  expect(partWay(seen.ghosts[0]?.opacity)).toBe(true);
});

test("with reduced motion each primitive starts nothing, and each scene shows where its motion ends", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const seen = await scenes(page);
  expect(seen.running).toBe(0);
  expect(seen.fade).toBeNull();
  expect(seen.arrive).toBeNull();
  expect(seen.words.map((w) => [w.text, w.opacity, w.inert])).toEqual([["Waiting for the browser…", 1, false]]);
  expect(seen.grows.inline).toBe("");
  expect(seen.grows.drawn).toBeCloseTo(seen.grows.natural, 1);
  expect(seen.narrows.inline).toBe("");
  expect(seen.narrows.drawn).toBeCloseTo(seen.narrows.natural, 1);
  expect(seen.tiles).toEqual(
    ["Try the new parser", "Fix the flaky reconnect test", "Sketch the release notes", "Retire the old notes"].map((title) => ({ title, transform: "", opacity: 1 })),
  );
  expect(seen.ghosts).toEqual([]);
});
