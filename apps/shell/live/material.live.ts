import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";
import { settled } from "../e2e/settled";

// The window's material in the running app (#94; DESIGN.md, Elevation & Depth): the canvas beside the rail carries the
// faint wash, the transcript's cards are lit from the top, and the primary answer is the gradient primary button. The
// screenshots in each theme are for the owner to judge that the wash is barely there.

/** The computed background image of the first element matching `selector`. */
const imageOf = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const el = document.querySelector(selector);
    return el ? getComputedStyle(el).backgroundImage : undefined;
  }, selector);

test("the canvas carries the wash, the cards the tile's light, and Allow the primary button's gradient, in both themes", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  const folder = path.join(ersa.dir, "material");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Rail" }).getByRole("button", { name: /^New session in / })).toBeVisible();

  // One tool call, done, then a request to write a file, waiting for the user.
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("tool");
  await words.press("Enter");
  await expect(page.locator(".tool-card")).toBeVisible({ timeout: 60_000 });
  await words.fill("write material.txt");
  await words.press("Enter");
  await expect(page.locator(".transcript-permission[data-open]")).toBeVisible({ timeout: 60_000 });

  // Two radial gradients over the canvas: the wash from the top right and the bottom left.
  expect((await imageOf(page, ".work"))?.match(/radial-gradient/g)).toHaveLength(2);
  // The cards and the primary answer: one top-lit linear gradient each.
  for (const selector of [".tool-card", ".transcript-permission", ".transcript-permission .button[data-variant='primary']"]) {
    expect(await imageOf(page, selector)).toMatch(/^linear-gradient\(/);
  }

  // The request's file path names the Windows user, so it is painted over in the screenshots.
  const hide = [page.locator(".transcript-permission dd", { hasText: ersa.dir })];
  await page.mouse.move(0, 0);
  await settled(page);
  await ersa.shot("material-dark", hide);
  await page.emulateMedia({ colorScheme: "light" });
  await settled(page);
  await ersa.shot("material-light", hide);
});
