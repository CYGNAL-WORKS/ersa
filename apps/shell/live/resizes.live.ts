import { mkdirSync } from "node:fs";
import path from "node:path";
import { settled } from "../e2e/settled";
import { expect, test } from "./harness";
import { heldSize, holdNextEase, letEaseGo } from "./held";

// What resizes in the running window (#817; DESIGN.md, Motion: Resize): a project's tiles and the workbench ease their
// size through the motion module's size ease. Each ease is held a tenth of the way as it starts, so its screenshot shows it
// part-way with nothing jumping, then let go, leaving nothing of it on the element. With reduced motion each size is
// taken at once. The tool card's open part is checked in tools.live.ts, which needs the real Claude Code for a tool.

// motion-ease-out does most of its moving early: a tenth of the way in time is well short of the end.
const EARLY = 1 / 10;

test("a project's tiles and the workbench ease open and closed, and change at once with reduced motion", async ({ ersa }) => {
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
  // A session, so the project has a tile to fold away.
  await page.getByRole("textbox", { name: "Message" }).fill("Hello");
  await page.keyboard.press("Enter");
  const tiles = rail.locator("li.rail-project .rail-group-tiles");
  await expect(tiles.locator(".session")).toHaveCount(1, { timeout: 60_000 });
  await settled(page);
  const full = (await tiles.boundingBox())!.height;
  const toggle = rail.locator("li.rail-project .rail-heading-toggle");

  // Collapsing: held half-way, the tiles' frame is part-way between their height and none.
  await holdNextEase(page, "li.rail-project .rail-group-tiles", EARLY);
  await toggle.click();
  const collapsing = await heldSize(page, "height");
  expect(collapsing).toBeGreaterThan(0);
  expect(collapsing).toBeLessThan(full);
  await ersa.shot("project-collapsing");
  await letEaseGo(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await tiles.boundingBox())?.height ?? 0).toBe(0);

  // Expanding: held half-way, then grown to the tiles' height.
  await holdNextEase(page, "li.rail-project .rail-group-tiles", EARLY);
  await toggle.click();
  const expanding = await heldSize(page, "height");
  expect(expanding).toBeGreaterThan(0);
  expect(expanding).toBeLessThan(full);
  await ersa.shot("project-expanding");
  await letEaseGo(page);
  await expect.poll(async () => (await tiles.boundingBox())?.height).toBe(full);

  // The workbench opening: held half-way, it is part-way to its width.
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
