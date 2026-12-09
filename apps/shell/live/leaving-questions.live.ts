import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { settled } from "../e2e/settled";
import { deliver, expect, test } from "./harness";
import { heldPartWay, holdNextEase, holdNextExit, letEaseGo, letGo } from "./held";

// A chip's list, the trust question above the composer's box, the rail's trust question and the quit question, in the
// running window (#101; DESIGN.md, Motion: Exit): each leaves by its arrival played back, held half-way so its
// screenshot, in light and in dark, shows it going, while the next keystroke already lands. Asked again part-way it
// comes back; with reduced motion it goes at once. Quit is never chosen.

// Late in an exit's time, where its fade shows; early in the trust card's, whose room is mostly closed after that.
const FADING = 4 / 5;
const CLOSING = 1 / 5;

/**
 * Saves a screenshot in light and in dark, leaving the window light. The folders are under the test's temporary folder,
 * whose path names the Windows user, and screenshots are published, so the name is first replaced wherever the page
 * shows it. A mask can't do it: it misses a card whose room is still easing.
 */
async function bothThemes(ersa: { page: Page; shot(name: string): Promise<void> }, name: string) {
  const { page } = ersa;
  await page.evaluate(() => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const hidden = node.textContent!.replace(/(\\Users\\)[^\\]+/g, "$1you");
      if (hidden !== node.textContent) node.textContent = hidden;
    }
  });
  expect(await page.locator("body").innerText()).not.toMatch(/\\Users\\(?!you\\)/);
  await ersa.shot(`${name}-light`);
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot(`${name}-dark`);
  await page.emulateMedia({ colorScheme: "light" });
}

/** What has keyboard focus, as a person would name it. */
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");

test.use({ actionTimeout: 30_000 });

test("chip lists and the trust and quit questions leave the way they came, and at once with reduced motion", async ({ ersa }) => {
  test.setTimeout(300_000);
  const { page } = ersa;
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  const rail = page.getByRole("navigation", { name: "Rail" });
  const screen = page.getByRole("region", { name: "New session" });
  const words = page.getByRole("textbox", { name: "Message" });
  const chip = screen.getByRole("button", { name: /^Project:/ });
  const [first, stranger, other] = ["first", "stranger", "other"].map((name) => {
    const folder = path.join(ersa.dir, name);
    mkdirSync(folder);
    return folder;
  });
  const addProject = async (folder: string) => {
    const answered = ersa.answerDialog(folder);
    await page.keyboard.press("Control+o");
    await answered;
  };
  await expect(chip).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByText("Detecting the backends")).toHaveCount(0, { timeout: 60_000 });

  // The composer's trust question arrives fading in as its room grows from nothing.
  await words.focus();
  await holdNextEase(page, ".new-session-trust", 1 / 10);
  await addProject(first!);
  const card = screen.getByRole("region", { name: /^Trust / });
  await expect(page.locator(".new-session-trust")).toHaveAttribute("data-easing", "");
  await bothThemes(ersa, "trust-card-arriving");
  await letEaseGo(page);
  await expect(card.getByRole("button", { name: "Cancel" })).toBeFocused();
  await bothThemes(ersa, "trust-card-open");

  // Canceled with Enter: it fades as its room closes, and what is typed next is in the words already.
  await holdNextExit(page, ".new-session-trust", CLOSING);
  await page.keyboard.press("Enter");
  await heldPartWay(page);
  await page.keyboard.type("Fix the build");
  await expect(words).toHaveValue("Fix the build");
  await bothThemes(ersa, "trust-card-leaving");

  // Asked again part-way, the one card turns around, in reach, with Cancel focused.
  await addProject(stranger!);
  await expect(page.locator(".new-session-trust")).toHaveCount(1);
  await expect(card).toHaveAccessibleName("Trust stranger?");
  await expect(card.getByRole("button", { name: "Cancel" })).toBeFocused();
  await settled(page.locator(".new-session-trust"));
  expect(await page.locator(".new-session-trust").evaluate((el) => [el.hasAttribute("inert"), getComputedStyle(el).opacity, el.getAnimations().length])).toEqual([false, "1", 0]);
  await bothThemes(ersa, "trust-card-back");
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(page.locator(".new-session-trust")).toHaveCount(0);
  await expect(chip).toHaveAccessibleName("Project: stranger");

  // The project chip's list, closed with Escape: focus is on the chip while the list slides back to it.
  await chip.click();
  const list = page.getByRole("listbox", { name: "Project" });
  await expect(list).toBeVisible();
  await settled(page.locator(".chip-list"));
  await holdNextExit(page, ".chip-list", FADING);
  await page.keyboard.press("Escape");
  await heldPartWay(page);
  await expect(chip).toBeFocused();
  await bothThemes(ersa, "chip-list-leaving");
  // The next keystroke lands on the chip: the arrow opens the same list again, turned around.
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".chip-list")).toHaveCount(1);
  await expect(list.getByRole("option", { selected: true })).toBeFocused();
  await settled(page.locator(".chip-list"));
  expect(await page.locator(".chip-list").evaluate((el) => [el.hasAttribute("inert"), getComputedStyle(el).opacity])).toEqual([false, "1"]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".chip-list")).toHaveCount(0);

  // Tab and Shift+Tab from an open list move on as they do when it goes at once, though it is still on the page.
  for (const key of ["Tab", "Shift+Tab"]) {
    const landed: string[] = [];
    for (const reducedMotion of ["reduce", "no-preference"] as const) {
      await page.emulateMedia({ reducedMotion });
      await chip.click();
      await expect(list.getByRole("option", { selected: true })).toBeFocused();
      await page.keyboard.press(key);
      await expect(page.locator(".chip-list")).toHaveCount(0);
      landed.push(await focused(page));
    }
    expect(landed[1], key).toBe(landed[0]);
  }

  // The rail's trust question, for the project once its trust is withdrawn.
  const more = rail.getByRole("button", { name: /stranger/ }).and(rail.locator("[aria-haspopup=menu]"));
  const choose = async (item: string) => {
    await more.click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await choose("Don't trust");
  await expect(rail.getByText("Not trusted")).toBeVisible();
  await choose("Trust…");
  const asked = rail.getByRole("region", { name: "Trust stranger?" });
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
  await settled(page.locator(".rail .trust-question"));
  await holdNextExit(page, ".rail .trust-question", FADING);
  await page.keyboard.press("Enter");
  await heldPartWay(page);
  await expect(more).toBeFocused();
  await bothThemes(ersa, "rail-trust-leaving");
  await letGo(page);
  await expect(page.locator(".rail .trust-question")).toHaveCount(0);
  await choose("Trust…");
  await asked.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(page.locator(".rail .trust-question")).toHaveCount(0);

  // A session waiting on a permission, so Quit asks first.
  await rail.getByRole("button", { name: "New session in stranger" }).click();
  await words.fill("write quit-check.txt");
  await page.keyboard.press("Enter");
  await expect(rail.getByText("Needs permission")).toBeVisible({ timeout: 60_000 });
  await words.focus();
  const quit = page.getByRole("region", { name: "Quit Ersa?" });
  const askQuit = () => deliver(page, "quit-requested", null);
  await askQuit();
  await expect(quit.getByRole("button", { name: "Cancel" })).toBeFocused();
  await settled(page.locator(".quit-question"));
  await bothThemes(ersa, "quit-question-open");
  await holdNextExit(page, ".quit-question", FADING);
  await page.keyboard.press("Enter");
  await heldPartWay(page);
  await expect(words).toBeFocused();
  await page.keyboard.type("still here");
  await expect(words).toHaveValue("still here");
  await bothThemes(ersa, "quit-question-leaving");

  // Asked again part-way, it comes back; canceled, it goes.
  await askQuit();
  await expect(quit.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(page.locator(".quit-question")).toHaveCount(1);
  await settled(page.locator(".quit-question"));
  expect(await page.locator(".quit-question").evaluate((el) => [el.hasAttribute("inert"), getComputedStyle(el).opacity])).toEqual([false, "1"]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".quit-question")).toHaveCount(0);
  await expect(words).toBeFocused();

  // With reduced motion on, each goes at once: an exit that started would be held, and stay.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await askQuit();
  await expect(quit.getByRole("button", { name: "Cancel" })).toBeFocused();
  await holdNextExit(page, ".quit-question");
  await page.keyboard.press("Enter");
  await expect(page.locator(".quit-question")).toHaveCount(0);
  await choose("Don't trust");
  await choose("Trust…");
  await holdNextExit(page, ".rail .trust-question");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".rail .trust-question")).toHaveCount(0);
  await rail.getByRole("button", { name: "New session", exact: true }).click();
  await chip.click();
  await holdNextExit(page, ".chip-list");
  await page.keyboard.press("Escape");
  await expect(page.locator(".chip-list")).toHaveCount(0);
  await words.focus();
  await addProject(other!);
  await expect(card.getByRole("button", { name: "Cancel" })).toBeFocused();
  await holdNextExit(page, ".new-session-trust");
  await page.keyboard.press("Enter");
  await expect(page.locator(".new-session-trust")).toHaveCount(0);
  await bothThemes(ersa, "reduced-motion-gone");
});
