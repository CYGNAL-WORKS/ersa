import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./harness";

// A message from another session in the running window (#852; FLOW-CO-WORK-R02): the stand-in, sent "peer",
// delivers one as Claude Code does (a `user` line with a `peer` origin), and the transcript shows it as from that
// session, naming it, never as the person's own bubble. In both themes.
// verifies: FLOW-CO-WORK-R02
test("a message from another session shows as from that session, naming it", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const folder = path.join(ersa.dir, "peer-check");
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();

  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("peer");
  await words.press("Enter");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript).toBeVisible({ timeout: 60_000 });

  const message = transcript.getByRole("group", { name: "Message from scratch-a" });
  await expect(message).toBeVisible({ timeout: 30_000 });
  await expect(message).toContainText("From scratch-a");
  await expect(message).toContainText("Hello from A");
  // The person's own bubble holds their words alone; the CLI's wrapper shows nowhere.
  await expect(transcript.getByRole("group", { name: "You" })).toHaveText("peer");
  await expect(transcript.getByText(/cross-session-message/)).toHaveCount(0);
  await ersa.shot("peer-message-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(message).toBeVisible();
  await ersa.shot("peer-message-dark");
});
