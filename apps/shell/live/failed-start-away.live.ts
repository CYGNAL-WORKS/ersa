import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// A message whose start fails while the person is on another session (#796; FLOW-SEND-MESSAGE-R05,
// FLOW-RESUME-SESSION, The backend fails to start), in the running window with the stand-in backend: written to a
// stopped session, which starts it again, and another session opened at once. The stand-in holds the start and fails
// it only once the other session shows. Coming back, the composer holds the message and the status line says why, in light and in dark.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });

async function newSession(page: Page, text: string) {
  await rail(page).getByRole("button", { name: /^New session in / }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill(text);
  await words.press("Enter");
}

test("a message whose start failed while away is in the composer on return, with its reason", async ({ ersa }) => {
  test.setTimeout(240_000);
  const folder = path.join(ersa.dir, "away-check");
  mkdirSync(folder);
  let page = ersa.page;
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(rail(page).getByRole("button", { name: /^New session in / })).toBeVisible();

  await newSession(page, "first");
  await expect(rail(page).locator("[data-session-id]")).toHaveCount(1, { timeout: 60_000 });
  const firstId = await rail(page).locator("[data-session-id]").getAttribute("data-session-id");
  await newSession(page, "second");
  await expect(rail(page).locator("[data-session-id]")).toHaveCount(2, { timeout: 60_000 });
  const tile = (id: string | null) => rail(page).locator(`[data-session-id="${id}"] .session`);
  const otherId = await rail(page).locator(`[data-session-id]:not([data-session-id="${firstId}"])`).getAttribute("data-session-id");

  // Quit and open again: both sessions are stopped, and starting one again will fail.
  await ersa.restart();
  page = ersa.page;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(tile(firstId)).toBeVisible({ timeout: 60_000 });
  await tile(firstId).click();
  await expect(tile(firstId)).toHaveAttribute("aria-current", "true");
  await expect(tile(firstId)).toContainText("Ended");
  const failStart = ersa.failResumes();

  // Written to, and left at once for the other session, before the start fails.
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("Fix the build");
  await words.press("Enter");
  await tile(otherId).click();
  await expect(tile(otherId)).toHaveAttribute("aria-current", "true");
  await expect(words).toHaveValue("");
  // Only now does the start fail: the session's tile reads Error.
  failStart();
  await expect(tile(firstId)).toContainText("Error", { timeout: 60_000 });
  await ersa.shot("away-while-it-failed");

  // Back: the message is in the composer, and the status line says why.
  await tile(firstId).click();
  await expect(tile(firstId)).toHaveAttribute("aria-current", "true");
  await expect(words).toHaveValue("Fix the build");
  const status = page.locator(".composer-status-line");
  await expect(status).toContainText("This stand-in was told not to resume.");
  await ersa.shot("back-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("back-dark");
  await page.emulateMedia({ colorScheme: "light" });
});
