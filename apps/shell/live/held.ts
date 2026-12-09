import { expect, type Page } from "@playwright/test";

// Holding a motion part-way in the running window, for its screenshot, then letting it go: an exit through the motion
// module's presence (DESIGN.md, Motion: Exit), held half-way the moment presence starts it; and a size ease (Motion:
// Resize), held where its caller asks in the first frame after size ease starts it.

/**
 * Holds the next exit of an element matching `selector` at `share` of its duration, half-way unless said, the moment
 * presence starts it: a Web Animation on an element that has just become inert. An exit is its enter played back, so
 * it fades late in its time; a size ease going with it moves early. The held element is kept on the page as
 * `window.held`.
 */
export async function holdNextExit(page: Page, selector: string, share = 1 / 2) {
  await page.evaluate(([selector, share]) => {
    const w = window as unknown as { held?: Element };
    w.held = undefined;
    const watch = new MutationObserver(() => {
      for (const el of document.querySelectorAll(`${selector}[inert]`)) {
        // Presence's own, not a CSS animation or transition.
        const going = el.getAnimations().filter((a) => !("animationName" in a) && !("transitionProperty" in a));
        if (going.length === 0) continue;
        for (const a of going) {
          a.pause();
          a.currentTime = Number(a.effect?.getComputedTiming().duration) * share;
        }
        w.held = el;
        watch.disconnect();
        return;
      }
    });
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
  }, [selector, share] as const);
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

/**
 * Holds the next size ease (DESIGN.md, Motion: Resize) on an element matching `selector` at `share` of its duration,
 * in the first frame after size ease starts it: a Web Animation the module started, not a CSS one. The held element is
 * `window.held`.
 */
export async function holdNextEase(page: Page, selector: string, share: number) {
  await page.evaluate(([selector, share]) => {
    const w = window as unknown as { held?: Element };
    w.held = undefined;
    const until = performance.now() + 10_000;
    const look = () => {
      for (const el of document.querySelectorAll(selector)) {
        // Reading a style starts the transitions the stylesheet gives it, so they are there to hold.
        getComputedStyle(el).opacity;
        const all = el.getAnimations();
        if (!all.some((a) => !("animationName" in a) && !("transitionProperty" in a))) continue;
        // The region's own fade, a CSS transition, is held with it, so the shot shows what it holds part-way too.
        for (const a of all) {
          a.pause();
          a.currentTime = Number(a.effect?.getComputedTiming().duration) * share;
        }
        w.held = el;
        return;
      }
      if (performance.now() < until) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, [selector, share] as const);
}

/** Waits until an ease is held, and gives the held element's size on `axis` there. */
export async function heldSize(page: Page, axis: "height" | "width") {
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { held?: Element }).held))).toBe(true);
  return page.evaluate((axis) => (window as unknown as { held: Element }).held.getBoundingClientRect()[axis], axis);
}

/** Lets the held ease play on to its end, and waits until nothing it set is left on the element. */
export async function letEaseGo(page: Page) {
  await page.evaluate(() => {
    for (const a of (window as unknown as { held: Element }).held.getAnimations()) a.play();
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = (window as unknown as { held: HTMLElement }).held;
        return !el.isConnected || (el.getAnimations().length === 0 && !el.hasAttribute("data-easing"));
      }),
    )
    .toBe(true);
}
