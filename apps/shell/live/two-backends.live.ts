import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { addProject, expect, test } from "./harness";

// A session of each backend side by side in the running app (#1059; FLOW-ORGANIZE-SESSIONS-R52), against a real Core
// and a stand-in for each CLI: both start and answer, and each can be renamed, in its tile's menu and in the header.
// Antigravity's takes its new name, which the CLI's own hub gives it (#1104).
test.use({ antigravity: true });

/** Until no transition runs, so a screenshot shows no menu part-way; a spinner never ends, so it isn't waited for. */
const settled = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => "transitionProperty" in a).length)).toBe(0);

test("a session of each backend runs side by side, and each can be renamed", async ({ ersa }) => {
  const { page } = ersa;
  const folder = path.join(ersa.dir, "two-backends");
  mkdirSync(folder);
  const rail = page.getByRole("navigation", { name: "Rail" });
  const screen = page.getByRole("region", { name: "New session" });
  const words = page.getByRole("textbox", { name: "Message" });
  const chip = screen.getByRole("button", { name: /^Backend:/ });
  const tiles = rail.locator("[data-session-id]");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addProject(ersa, folder);
  await expect(screen.getByText("Adding the project…")).toHaveCount(0);

  // Claude Code is offered first, and is the one a new session starts with.
  await expect(chip).toHaveAccessibleName("Backend: Claude Code", { timeout: 60_000 });
  await chip.click();
  const offered = page.getByRole("listbox", { name: "Backend" }).getByRole("option");
  await expect(offered).toHaveCount(2);
  await expect(offered.nth(0)).toContainText("Claude Code");
  await expect(offered.nth(1)).toContainText("Antigravity");
  await settled(page);
  await ersa.shot("both-backends");
  await page.keyboard.press("Escape");
  await words.fill("Sketch the release notes");
  await words.press("Enter");
  await expect(page.getByRole("region", { name: "Transcript" })).toBeVisible({ timeout: 60_000 });
  await expect(tiles).toHaveCount(1);
  const claude = await tiles.first().getAttribute("data-session-id");

  await rail.getByRole("button", { name: "New session" }).first().click();
  await chip.click();
  await offered.nth(1).click();
  await expect(chip).toHaveAccessibleName("Backend: Antigravity");
  await words.fill("Tidy the changelog");
  await words.press("Enter");
  await expect(tiles).toHaveCount(2, { timeout: 60_000 });
  const antigravity = rail.locator(`[data-session-id]:not([data-session-id="${claude}"])`);
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript).toContainText("Tidy the changelog", { timeout: 60_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);

  const title = page.locator(".session-heading");
  await expect(title).toHaveAttribute("tabindex", "0");
  const menuOf = async (tile: typeof antigravity) => {
    await tile.click({ button: "right" });
    const menu = page.locator('.menu:not([aria-hidden="true"])[role="menu"]').first();
    await expect(menu.getByRole("menuitem", { name: /^Delete/ })).toBeVisible();
    return menu;
  };
  const menu = await menuOf(antigravity);
  await settled(page);
  await ersa.shot("antigravity-rename");
  await menu.getByRole("menuitem", { name: /^Rename/ }).click();
  const field = antigravity.getByRole("textbox");
  await field.fill("Changelog, tidied");
  await field.press("Enter");
  await expect(field).toHaveCount(0, { timeout: 30_000 });
  await expect(antigravity).toContainText("Changelog, tidied");
  await expect(title).toContainText("Changelog, tidied");
  await settled(page);
  await ersa.shot("antigravity-renamed");

  const claudeTile = rail.locator(`[data-session-id="${claude}"]`);
  await claudeTile.click();
  await expect(title).toHaveAttribute("tabindex", "0", { timeout: 30_000 });
  const withRename = await menuOf(claudeTile);
  await expect(withRename.getByRole("menuitem", { name: /^Rename/ })).toBeVisible();
  await settled(page);
  await ersa.shot("claude-code-rename");
});
