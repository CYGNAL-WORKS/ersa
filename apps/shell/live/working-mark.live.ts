import path from "node:path";
import { mkdirSync } from "node:fs";
import { expect, test } from "./harness";

// The foot of the running turn in the running window (GLOSSARY, Working mark): while a turn plays on the real CLI's
// recorded timing, its foot shows the working mark, the time since the turn started, counting, and the output tokens
// once the backend reports any; once the turn completes, the foot goes.
test("a running turn's foot shows the working mark, its time and its tokens, and goes when the turn ends", async ({ ersa }) => {
  test.setTimeout(180_000);
  const { page } = ersa;
  const folder = path.join(ersa.dir, "working-mark");
  mkdirSync(folder);

  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  // The stand-in plays the essay turn of a real recording as it arrived: thinking, then streamed words.
  await words.fill("play live");
  await words.press("Enter");

  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByRole("img", { name: "Working" })).toBeVisible({ timeout: 60_000 });
  const foot = transcript.locator(".transcript-foot");
  // The clock counts: a time of whole seconds that moves on.
  await expect(foot).toHaveText(/^\d+s/, { timeout: 30_000 });
  const first = await foot.textContent();
  await expect(foot).not.toHaveText(first ?? "", { timeout: 10_000 });
  // The tokens the backend reports for the turn, after a middle dot.
  await expect(foot).toHaveText(/^\d+s · [\d.]+k? tokens?$/, { timeout: 60_000 });
  await ersa.shot("working");

  // The turn completes, and its foot goes.
  await expect(page.getByRole("form", { name: "Composer" }).getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 120_000 });
  await expect(transcript.getByRole("img", { name: "Working" })).toHaveCount(0);
  await expect(foot).toHaveCount(0);
});
