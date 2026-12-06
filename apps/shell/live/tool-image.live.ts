import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./harness";

// An image a tool returns, on its card in the running window (#853; FLOW-CO-WORK-R03): the stand-in, sent "image",
// reads a picture with the Read tool as Claude Code carries one (2.1.330/05-read-image), and the card, opened, shows
// the picture under Output as a message's attached image shows, at most size-attachment-image either way and keeping
// its proportions. In both themes.
// verifies: FLOW-CO-WORK-R03
test("an image a tool returns shows on its card, capped and in proportion", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const folder = path.join(ersa.dir, "tool-image-check");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();

  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("image");
  await words.press("Enter");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript).toBeVisible({ timeout: 60_000 });

  const row = transcript.getByRole("button", { name: /^Read picture\.png, Done/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  const picture = transcript.getByRole("img", { name: "Image from Read" });
  await expect(picture).toBeVisible();
  await expect(transcript.getByText("No output")).toHaveCount(0);

  // The picture is 320 by 200: drawn at most size-attachment-image wide, as tall as its proportions give.
  const cap = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--size-attachment-image")));
  const box = await picture.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(cap + 0.5);
  expect(box!.height).toBeLessThanOrEqual(cap + 0.5);
  expect(box!.width / box!.height).toBeCloseTo(320 / 200, 1);
  await ersa.shot("tool-image-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(picture).toBeVisible();
  await ersa.shot("tool-image-dark");
});
