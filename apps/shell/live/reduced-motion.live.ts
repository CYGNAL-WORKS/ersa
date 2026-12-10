import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// Reduced motion is one rule in the theme (DESIGN.md, Motion; ARCH-CORE-R27), in the running window with the stand-in
// backend: after each step, nothing that step set moving is still running, and nothing loops.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });

// Every transition and animation on the page that has not ended, read once the step's frames have been drawn. One kept
// at its end by its fill is listed by getAnimations() but has finished.
const running = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return document
      .getAnimations()
      .filter((going) => going.playState !== "finished")
      .map((going) => ("animationName" in going ? String(going.animationName) : "transitionProperty" in going ? String(going.transitionProperty) : going.id));
  });

// Turns reduced motion on, then waits for what the window set moving before that to end. The window starts loading before
// the check can turn it on, and a transition already begun keeps the duration it began with, such as a button's colour
// as the rail fills; the rule governs what starts once it is on. A loop still fails the check: the rule makes a running
// animation's iteration count one, and one still running when the wait gives up is listed by the first look.
async function reduceMotion(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() =>
    Promise.race([
      Promise.all(document.getAnimations().map((going) => going.finished.catch(() => {}))),
      new Promise((done) => setTimeout(done, 5_000)),
    ]),
  );
}

// verifies: ARCH-CORE-R27
test("with reduced motion on, nothing moves or loops in the window", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  await reduceMotion(page);
  await expect(page.getByRole("region", { name: "New session" })).toBeVisible();
  expect(await running(page)).toEqual([]);
  await ersa.shot("new-session");

  const folder = path.join(ersa.dir, "still");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  expect(await running(page)).toEqual([]);
  await ersa.shot("trust-question");
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(rail(page).getByRole("button", { name: /^New session in / })).toBeVisible();

  await rail(page).getByRole("button", { name: /^New session in / }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("Hold still");
  await words.press("Enter");
  await expect(rail(page).locator("[data-session-id]")).toHaveCount(1, { timeout: 60_000 });
  expect(await running(page)).toEqual([]);
  await ersa.shot("session");
});
