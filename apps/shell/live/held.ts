import { expect, type Page } from "@playwright/test";

// Holding an exit part-way in the running window, for its screenshot: what leaves through the motion module's presence
// (DESIGN.md, Motion: Exit) is held half-way the moment presence starts it, checked, shot, then let go.

/**
 * Holds the next exit of an element matching `selector` half-way, the moment presence starts it: a Web Animation on
 * an element that has just become inert. The held element is kept on the page as `window.held`.
 */
export async function holdNextExit(page: Page, selector: string) {
  await page.evaluate((selector) => {
    const w = window as unknown as { held?: Element };
    w.held = undefined;
    const watch = new MutationObserver(() => {
      for (const el of document.querySelectorAll(`${selector}[inert]`)) {
        // Presence's own, not a CSS animation or transition.
        const going = el.getAnimations().filter((a) => !("animationName" in a) && !("transitionProperty" in a));
        if (going.length === 0) continue;
        for (const a of going) {
          a.pause();
          a.currentTime = Number(a.effect?.getComputedTiming().duration) / 2;
        }
        w.held = el;
        watch.disconnect();
        return;
      }
    });
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
  }, selector);
}

/** Waits until an exit is held, then checks its element is out of reach, unheard and part-faded where it was. */
export async function heldPartWay(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { held?: Element }).held))).toBe(true);
  const seen = await page.evaluate(() => {
    const el = (window as unknown as { held: HTMLElement }).held;
    return { inert: el.hasAttribute("inert"), hidden: el.getAttribute("aria-hidden"), opacity: Number(getComputedStyle(el).opacity) };
  });
  expect([seen.inert, seen.hidden]).toEqual([true, "true"]);
  expect(seen.opacity).toBeGreaterThan(0);
  expect(seen.opacity).toBeLessThan(1);
}

/** Lets the held exit play on to its end, and waits until its element has gone. */
export async function letGo(page: Page) {
  await page.evaluate(() => {
    for (const a of (window as unknown as { held: Element }).held.getAnimations()) a.play();
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { held: Element }).held.isConnected)).toBe(false);
}
