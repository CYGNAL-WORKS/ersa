import { mkdirSync } from "node:fs";
import path from "node:path";
import { settled } from "../e2e/settled";
import { expect, test } from "./harness";
import { heldSize, holdNextEase, letEaseGo } from "./held";

// What resizes in the running window (#817; DESIGN.md, Motion: Resize): a project's tiles, a tool card's open part and
// the workbench ease their size through the motion module's size ease. Each ease is held a tenth of the way as it
// starts, so its screenshot shows it part-way with nothing jumping, then let go, leaving nothing of it on the element.
// With reduced motion each size is taken at once. The tool card opens on the stand-in's one Read call.

// motion-ease-out does most of its moving early: a tenth of the way in time is well short of the end.
const EARLY = 1 / 10;

test("a project's tiles, a tool card and the workbench ease open and closed, and change at once with reduced motion", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  const rail = page.getByRole("navigation", { name: "Rail" });
  const folder = path.join(ersa.dir, "resizes");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  // A session, so the project has a tile to fold away. Sent `tool`, the stand-in calls Read once, for a tool card.
  await page.getByRole("textbox", { name: "Message" }).fill("tool");
  await page.keyboard.press("Enter");
  const tiles = rail.locator("li.rail-project .rail-group-tiles");
  await expect(tiles.locator(".session")).toHaveCount(1, { timeout: 60_000 });
  await settled(page);
  const full = (await tiles.boundingBox())!.height;
  const toggle = rail.locator("li.rail-project .rail-heading-toggle");

  // Collapsing: held a tenth of the way, the tiles' frame is part-way between their height and none.
  await holdNextEase(page, "li.rail-project .rail-group-tiles", EARLY);
  await toggle.click();
  const collapsing = await heldSize(page, "height");
  expect(collapsing).toBeGreaterThan(0);
  expect(collapsing).toBeLessThan(full);
  await ersa.shot("project-collapsing");
  await letEaseGo(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await tiles.boundingBox())?.height ?? 0).toBe(0);

  // Expanding: held a tenth of the way, then grown to the tiles' height.
  await holdNextEase(page, "li.rail-project .rail-group-tiles", EARLY);
  await toggle.click();
  const expanding = await heldSize(page, "height");
  expect(expanding).toBeGreaterThan(0);
  expect(expanding).toBeLessThan(full);
  await ersa.shot("project-expanding");
  await letEaseGo(page);
  await expect.poll(async () => (await tiles.boundingBox())?.height).toBe(full);

  // A tool card opening: held a tenth of the way, its open part is part-way to the height of what it holds. The
  // stand-in never ends its turn, so it is the session's first message that asked for the call.
  const read = page.getByRole("region", { name: "Transcript" }).getByRole("button", { name: /^Read .*, Done$/ });
  await expect(read).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await holdNextEase(page, ".tool-open", EARLY);
  await read.click();
  const card = await heldSize(page, "height");
  expect(card).toBeGreaterThan(0);
  await ersa.shot("tool-card-opening");
  await letEaseGo(page);
  await expect(read.locator("xpath=..").locator(".tool-output")).toHaveText("A line the stand-in read.");
  expect(card).toBeLessThan((await read.locator("xpath=..").locator(".tool-open").boundingBox())!.height);

  // The workbench opening: held a tenth of the way, it is part-way to its width.
  await holdNextEase(page, ".workbench", EARLY);
  await rail.getByRole("button", { name: "Arrange sessions" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Developer pane" }).click();
  const opening = await heldSize(page, "width");
  const widest = Number(await page.getByRole("separator", { name: "Resize workbench" }).getAttribute("aria-valuenow"));
  expect(opening).toBeGreaterThan(0);
  expect(opening).toBeLessThan(widest);
  await ersa.shot("workbench-opening");
  await letEaseGo(page);
  await expect.poll(async () => Math.round((await page.locator(".workbench").boundingBox())?.width ?? 0)).toBe(widest);

  // With reduced motion each size is taken at once: nothing starts, in either theme.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(await tiles.evaluate((el) => el.getAnimations().length)).toBe(0);
  expect((await tiles.boundingBox())?.height ?? 0).toBe(0);
  await ersa.shot("collapsed-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await toggle.click();
  expect(await tiles.evaluate((el) => el.getAnimations().length)).toBe(0);
  expect((await tiles.boundingBox())?.height).toBe(full);
  await settled(page);
  await ersa.shot("expanded-with-workbench-dark");
});
