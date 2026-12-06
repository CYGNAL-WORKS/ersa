import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Waits until nothing on the page, or in `target`'s element and under it, is still easing or arriving: the fonts
 * loaded, every image decoded (an image fades in once drawn), and two frames first, so what a step before set off (a hover, a focus, a theme, a resize) has been styled and
 * its transitions have started, then until every animation with an end has ended. A spinner's, which has none, is
 * not waited on. A test reads a look or takes a screenshot after this, never after a pause sized to pass, which fails
 * by chance on a busy machine (scripts/fixed-pauses.test.mjs refuses one).
 */
export async function settled(target: Page | Locator): Promise<void> {
  // A page is read whole; a locator, its element and everything under it.
  const run = <T>(fn: (el: Element | null) => T | Promise<T>) => ("goto" in target ? target.evaluate(fn, null) : target.evaluate(fn));
  // The fonts first: a box's place can follow text whose height the fonts set.
  await run(() => document.fonts.ready.then(() => undefined));
  // An image that fails to decode is settled too: it shows its failed state.
  await run((el) => Promise.all([...(el ?? document).querySelectorAll("img")].map((img) => img.decode().catch(() => undefined))).then(() => undefined));
  await run(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect
    .poll(() => run((el) => (el ? el.getAnimations({ subtree: true }) : document.getAnimations()).filter((a) => a.effect?.getTiming().iterations !== Infinity).length))
    .toBe(0);
}
