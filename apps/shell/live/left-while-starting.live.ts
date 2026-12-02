import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// Leaving a session while it starts again, in the running window with the stand-in backend (#778;
// PROTO-AGENT-EVENTS-R27, PROTO-CORE-API-R173, FLOW-RESUME-SESSION Variations): a message sent to a stopped session,
// and another session opened at once, before it has started. The start goes on, the session's tile follows its run
// rather than reading Ended, and opening it again shows the message in its transcript. How far the start had come
// when the other session opened is not held still here: Core's tests hold each ordering with a gate.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });

async function newSession(page: Page, text: string) {
  await rail(page).getByRole("button", { name: /^New session in / }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill(text);
  await words.press("Enter");
}

test("a session left while it starts again runs on and shows its run when opened again", async ({ ersa }) => {
  test.setTimeout(240_000);
  const folder = path.join(ersa.dir, "left-check");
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

  // Quit and open again: both sessions' backends ended with Ersa, and their tiles read Ended.
  await ersa.restart();
  page = ersa.page;
  await expect(tile(firstId)).toBeVisible({ timeout: 60_000 });
  await tile(firstId).click();
  await expect(tile(firstId)).toHaveAttribute("aria-current", "true");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(tile(firstId)).toContainText("Ended");
  await ersa.shot("stopped");

  // Written to, and left at once for the other session, before Core has started it.
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("again");
  await words.press("Enter");
  await tile(otherId).click();
  await expect(tile(otherId)).toHaveAttribute("aria-current", "true");
  // The tile of the session left follows its run: it no longer reads Ended.
  await expect(tile(firstId)).not.toContainText("Ended", { timeout: 60_000 });
  await ersa.shot("left-while-starting");

  // Opened again: the transcript has the message the run took.
  await tile(firstId).click();
  await expect(tile(firstId)).toHaveAttribute("aria-current", "true");
  await expect(transcript.getByText("again", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(tile(firstId)).not.toContainText("Ended");
  await ersa.shot("opened-again");
});
