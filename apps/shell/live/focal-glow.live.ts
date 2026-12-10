import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// The screen's one focal glow in the running window (DESIGN.md, Elevation & Depth): an open permission request in the
// transcript holds it, fading in as it arrives over motion-settle, while the focused composer shows its focus by its
// edge alone; once the request is answered, the card rests like any card and the focused composer takes the glow.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });
const OPEN = ".transcript-permission[data-open]";

/** The computed shadow, and the shadow transition with its tokens, of the first element matching `selector`. */
const glowOf = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return undefined;
    const style = getComputedStyle(el);
    const root = getComputedStyle(document.documentElement);
    const properties = style.transitionProperty.split(",").map((p) => p.trim());
    const at = properties.indexOf("box-shadow");
    const durations = style.transitionDuration.split(",").map((d) => d.trim());
    const easings = style.transitionTimingFunction.split(/,(?![^(]*\))/).map((e) => e.trim());
    return {
      shadow: style.boxShadow,
      transition: at < 0 ? undefined : { duration: parseFloat(durations[at] ?? "0") * 1000, easing: easings[at] },
      token: { duration: parseFloat(root.getPropertyValue("--motion-settle")), easing: root.getPropertyValue("--motion-ease-out").trim() },
      running: el.getAnimations().filter((a) => a.playState === "running" && "transitionProperty" in a).map((a) => String((a as CSSTransition).transitionProperty)),
      titleFamily: el.querySelector(".transcript-card-title") ? getComputedStyle(el.querySelector(".transcript-card-title") as Element).fontFamily : undefined,
      heading: root.getPropertyValue("--type-heading-family").trim(),
    };
  }, selector);

async function askToWrite(ersa: { page: Page; dir: string; answerDialog: (answer: string) => Promise<unknown> }, name: string) {
  const { page } = ersa;
  const folder = path.join(ersa.dir, name);
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(rail(page).getByRole("button", { name: /^New session in / })).toBeVisible();
  // The stand-in asks permission to write the file, as Claude Code's Write tool does. Watched from before it is asked:
  // what the card's glow is doing a frame after the card arrives.
  const arrival = page.evaluate(
    (selector) =>
      new Promise<string[]>((done) => {
        const seen = () => {
          const card = document.querySelector(selector);
          if (!card) return false;
          requestAnimationFrame(() =>
            done(card.getAnimations().filter((a) => "transitionProperty" in a && a.playState === "running").map((a) => String((a as CSSTransition).transitionProperty))),
          );
          return true;
        };
        if (seen()) return;
        const watch = new MutationObserver(() => seen() && watch.disconnect());
        watch.observe(document.body, { subtree: true, childList: true, attributes: true });
      }),
    OPEN,
  );
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill(`write ${name}.txt`);
  await words.press("Enter");
  return arrival;
}

test("an open permission request holds the one focal glow, fading in, and gives it back to the composer once answered", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  const arrival = askToWrite(ersa, "glow");
  const card = page.locator(OPEN);
  await expect(card).toBeVisible({ timeout: 60_000 });
  // The card arrives with its glow fading in, not already lit.
  expect(await arrival).toContain("box-shadow");

  // It arrives fading its glow in, as a change of its own shadow over motion-settle with motion-ease-out.
  const arriving = await glowOf(page, OPEN);
  expect(arriving?.transition).toEqual({ duration: arriving?.token.duration, easing: arriving?.token.easing });
  expect(arriving?.token.duration).toBeGreaterThan(0);
  // Its title is in the heading face.
  const face = (family?: string) => family?.replace(/["']/g, "");
  expect(face(arriving?.titleFamily)).toBe(face(arriving?.heading));

  // With the composer focused, the request keeps the glow and the composer shows its focus by its edge alone.
  await page.getByRole("textbox", { name: "Message" }).focus();
  await expect.poll(async () => (await glowOf(page, OPEN))?.running, { timeout: 10_000 }).toEqual([]);
  expect((await glowOf(page, OPEN))?.shadow).not.toBe("none");
  await expect.poll(async () => (await glowOf(page, ".composer-box"))?.shadow).toBe("none");
  await ersa.shot("request-open");

  // Answered, the card rests like any card, and the focused composer takes the glow.
  await page.getByRole("region", { name: "Transcript" }).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.locator(OPEN)).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("textbox", { name: "Message" }).focus();
  await expect.poll(async () => (await glowOf(page, ".transcript-permission"))?.shadow).toBe("none");
  // Its title is back in the ui face, as every other card's.
  const rested = await glowOf(page, ".transcript-permission");
  expect(rested?.titleFamily?.replace(/["']/g, "")).not.toBe(rested?.heading.replace(/["']/g, ""));
  await expect.poll(async () => (await glowOf(page, ".composer-box"))?.shadow).not.toBe("none");
  await ersa.shot("request-answered");
});

test("with reduced motion on, an open permission request's glow appears at once", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce" });
  const arrival = askToWrite(ersa, "still");
  await expect(page.locator(OPEN)).toBeVisible({ timeout: 60_000 });
  expect(await arrival).toEqual([]);
  const glow = await glowOf(page, OPEN);
  expect(glow?.running).toEqual([]);
  expect(glow?.shadow).not.toBe("none");
});
