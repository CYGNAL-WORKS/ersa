import { mkdirSync } from "node:fs";
import path from "node:path";
import { addProject, expect, test } from "./harness";

// A message from another session in the running window (#852; FLOW-CO-WORK-R02): the stand-in, sent "peer",
// delivers one as Claude Code does (a `user` line with a `peer` origin), and the transcript shows it as from that
// session, naming it, never as the person's own bubble. In both themes.
// verifies: FLOW-CO-WORK-R02
test("a message from another session shows as from that session, naming it", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const folder = path.join(ersa.dir, "peer-check");
  mkdirSync(folder);
  await addProject(ersa, folder);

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

// The same message, sent by a session the window lists: the stand-in, sent "address", gives the sender's address as its
// own, and the message's header opens that session (#861).
// verifies: FLOW-CO-WORK-R04
test("a message from one of Ersa's sessions opens that session from its header", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const folder = path.join(ersa.dir, "peer-link");
  mkdirSync(folder);
  await addProject(ersa, folder);
  const rail = page.getByRole("navigation", { name: "Rail" });
  const transcript = page.getByRole("region", { name: "Transcript" });
  const start = async (message: string) => {
    const words = page.getByRole("textbox", { name: "Message" });
    await words.fill(message);
    await words.press("Enter");
    await expect(transcript.getByRole("group", { name: "You" })).toHaveText(message, { timeout: 60_000 });
  };
  await start("address");
  await rail.getByRole("button", { name: "New session", exact: true }).click();
  await start("peer");

  const header = transcript.getByRole("button", { name: "Open scratch-a" });
  await expect(header).toBeVisible({ timeout: 30_000 });
  await header.focus();
  await ersa.shot("peer-link-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("peer-link-dark");
  await header.click();
  await expect(transcript.getByRole("group", { name: "You" })).toHaveText("address");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
});
