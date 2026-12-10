import { expect, test } from "./harness";

// The title bar's Menu button and Ersa's menu in the running window (CMP-TITLE-BAR-R04 to R08): the button opens File
// and View, Alt alone, Alt+F and Alt+V open them from the keyboard, Ctrl+, shows the settings page and Ctrl+N the
// new-session screen, and View's Developer pane opens and closes the workbench, checked while it is open.
//
// The keys reach the page through WebView2's own handling of key input (Chromium's), as Playwright sends them; a real
// keyboard's lone Alt also passes Windows' own menu mode, which only the owner's hand check reaches. Nothing here
// presses on the bar's empty part.

test("the Menu button and the keys open Ersa's menu, and its items run their commands", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.getByText(`Attached to ${ersa.label}`)).toBeVisible();
  const bar = page.locator(".title-bar");
  const button = bar.getByRole("button", { name: "Menu" });
  const menu = (name: string) => page.getByRole("menu", { name, exact: true });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });

  // The button, at the bar's leading edge above New session, opens File and View beneath it.
  const at = (await button.boundingBox())!;
  const newSession = (await rail.getByRole("button", { name: "New session" }).boundingBox())!;
  expect(Math.round(at.x)).toBe(Math.round(newSession.x));
  await button.click();
  await expect(menu("Menu")).toBeVisible();
  await expect(menu("Menu").getByRole("menuitem")).toHaveText(["File", "View"]);
  const below = (await menu("Menu").boundingBox())!;
  expect(Math.round(below.x)).toBe(Math.round(at.x));
  expect(below.y).toBeGreaterThanOrEqual(44);
  await item("File").click();
  await expect(menu("File")).toBeVisible();
  await ersa.shot("file-open-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("file-open-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // Escape closes File, then the menu, and focus is back on the button.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(menu("Menu")).toBeHidden();
  await expect(button).toBeFocused();

  // Alt alone opens the menu on File; Alt+F and Alt+V open File and View alone.
  await page.keyboard.press("Alt");
  await expect(menu("Menu")).toBeVisible();
  await expect(item("File")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu("Menu")).toBeHidden();
  await page.keyboard.press("Alt+f");
  await expect(menu("File")).toBeVisible();
  await expect(menu("Menu")).toHaveCount(0);
  await ersa.shot("alt-f");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+v");
  await expect(menu("View")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu("View")).toBeHidden();

  // Ctrl+, shows the settings page, and Ctrl+N the new-session screen, with no menu.
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await ersa.shot("settings");
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeHidden();
  await expect(page.getByRole("region", { name: "New session" })).toBeVisible();

  // View's Developer pane opens the workbench and is checked while it is open; chosen again, it closes it.
  const workbench = page.getByRole("complementary", { name: "Developer" });
  await button.click();
  await item("View").click();
  await page.getByRole("menuitemcheckbox", { name: "Developer pane" }).click();
  await expect(workbench).toBeVisible();
  await button.click();
  await item("View").click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Developer pane" })).toHaveAttribute("aria-checked", "true");
  await ersa.shot("view-checked-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("view-checked-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("menuitemcheckbox", { name: "Developer pane" }).click();
  await expect(workbench).toBeHidden();
});
