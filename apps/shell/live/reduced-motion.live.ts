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

// verifies: ARCH-CORE-R27
test("with reduced motion on, nothing moves or loops in the window", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce" });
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
