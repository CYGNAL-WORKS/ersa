import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// What leaves through the motion module's presence, in the running window (#816; DESIGN.md, Motion: Exit and
// Crossfade): the menu, an attachment, and the sign-in note and its words. Each exit is held half-way as it starts, so
// its screenshot shows it part-way: still where it was, out of reach and hidden from assistive technology. Let go, it
// goes. With reduced motion on, it goes at once. The shelf leaving is checked in shelf.live.ts, which needs the real
// Claude Code to ask for permission.

/**
 * Holds the next exit of an element matching `selector` half-way, the moment presence starts it: a Web Animation on
 * an element that has just become inert. The held element is kept on the page as `window.held`.
 */
async function holdNextExit(page: Page, selector: string) {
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
async function heldPartWay(page: Page) {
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
async function letGo(page: Page) {
  await page.evaluate(() => {
    for (const a of (window as unknown as { held: Element }).held.getAnimations()) a.play();
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { held: Element }).held.isConnected)).toBe(false);
}

test("the menu and an attachment stay where they were as they leave, out of reach, then go, and at once with reduced motion", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  const rail = page.getByRole("navigation", { name: "Rail" });
  const arrange = rail.getByRole("button", { name: "Arrange sessions" });
  await expect(arrange).toBeEnabled({ timeout: 60_000 });

  // The arrange menu, closed with Escape.
  await arrange.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await holdNextExit(page, ".menu");
  await page.keyboard.press("Escape");
  await heldPartWay(page);
  await ersa.shot("menu-leaving");
  await letGo(page);
  await expect(arrange).toBeFocused();

  // An attachment, removed: the others keep their places until it has gone.
  const folder = path.join(ersa.dir, "exits");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEnabled({ timeout: 60_000 });
  const files = ["first.md", "second.md", "third.md"].map((name) => {
    const file = path.join(folder, name);
    writeFileSync(file, `${name}\n`);
    return file;
  });
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  const picked = ersa.answerDialog(files);
  await page.getByRole("menuitem", { name: "Add files…" }).click();
  await picked;
  const chips = page.locator(".composer-attachment");
  await expect(chips).toHaveCount(3);
  await holdNextExit(page, ".composer-attachment");
  await page.getByRole("button", { name: "Remove second.md" }).click();
  await heldPartWay(page);
  await expect(chips).toHaveCount(3);
  await ersa.shot("attachment-leaving");
  await letGo(page);
  await expect(chips).toHaveCount(2);

  // With reduced motion on, each goes at once: nothing is left part-way.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Remove third.md" }).click();
  await expect(chips).toHaveCount(1);
  await arrange.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu")).toHaveCount(0);
  await ersa.shot("reduced-motion-gone");
});

test.describe("the sign-in note", () => {
  test.use({ signedOut: true });

  test("its words crossfade, and the note leaves the way it came, then goes", async ({ ersa }) => {
    test.setTimeout(180_000);
    const { page } = ersa;
    const screen = page.getByRole("region", { name: "New session" });
    await expect(page.locator(".sign-in-note")).toBeVisible({ timeout: 60_000 });

    // Sign in, refused by the stand-in: the old words fade out in the same place as the new ones come.
    await holdNextExit(page, ".sign-in-line");
    await screen.getByRole("button", { name: "Sign in" }).click();
    await heldPartWay(page);
    await expect(page.locator(".sign-in-line")).toHaveCount(2);
    await ersa.shot("words-crossfading");
    await letGo(page);
    await expect(page.locator(".sign-in-line")).toHaveCount(1);

    // Signed in elsewhere; the window comes back and reads the backends again: the note leaves.
    await holdNextExit(page, ".composer-note");
    ersa.signInElsewhere();
    await ersa.closeWindow();
    await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(false);
    await ersa.openWindow();
    await heldPartWay(page);
    // Its room closes around it, clipping it, so the note never paints over the wordmark above.
    await expect(page.locator(".new-session-above")).toHaveAttribute("data-easing", "");
    await ersa.shot("note-leaving");
    await letGo(page);
    await expect(page.locator(".sign-in-note")).toHaveCount(0);
    await ersa.shot("note-gone");
  });
});
