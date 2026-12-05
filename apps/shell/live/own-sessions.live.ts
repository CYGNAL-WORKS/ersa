import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./harness";
import { encodeCwd } from "./real-claude";

// Ersa lists only its own sessions (#706; FLOW-RESUME-SESSION-R24, R34, R35): a folder that holds a conversation had in
// the CLI is added as a project, and no tile comes with it; the new-session screen stays, and the Resume list offers
// the conversation. With the stand-in backend, whose session records go to the test's own folder
// (`CLAUDE_CONFIG_DIR`), the conversation is a record written there as the CLI files one for a run typed at its
// prompt: the stand-in writes none that a folder's listing finds.

/** A record of a conversation had in the CLI at the keyboard, filed for `cwd` under `home` as the CLI files it. */
function writeTerminalRecord(home: string, cwd: string, sessionId: string) {
  const dir = path.join(home, "projects", encodeCwd(cwd));
  mkdirSync(dir, { recursive: true });
  const entry = (type: string, uuid: string, timestamp: string, message: object) =>
    JSON.stringify({ type, uuid, sessionId, cwd, entrypoint: "cli", timestamp, message });
  const lines = [
    entry("user", "u-1", "2026-11-20T09:00:00.000Z", { role: "user", content: "Tidy the changelog from the terminal" }),
    entry("assistant", "a-1", "2026-11-20T09:00:05.000Z", {
      id: "msg-1",
      role: "assistant",
      type: "message",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "The changelog is tidy." }],
    }),
  ];
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), lines.join("\n") + "\n");
}

test("a project added with a conversation from the CLI brings no tile, and the Resume list offers it", async ({ ersa }) => {
  const folder = path.join(ersa.dir, "own-check");
  mkdirSync(folder);
  writeTerminalRecord(path.join(ersa.dir, "claude"), folder, "6b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e");

  const page = ersa.page;
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("A first message, not sent");
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();

  // The project is in the rail and chosen, with no tile under it: the new-session screen stays as it was.
  const rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.getByText("own-check", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Project: own-check" })).toBeVisible();
  await expect(rail.locator("[data-session-id]")).toHaveCount(0);
  await expect(words).toHaveValue("A first message, not sent");
  await ersa.shot("added");

  // The conversation is on the Resume list, under its project.
  await rail.getByRole("button", { name: "Arrange sessions" }).click();
  await page.getByRole("menuitem", { name: "Resume a session" }).click();
  const list = page.locator(".resume-list");
  await expect(list.getByRole("heading", { name: "Resume a session" })).toBeVisible();
  const row = list.getByRole("button", { name: /Tidy the changelog from the terminal/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("own-check");
  await ersa.shot("offered");

  // Chosen, it is a session in the rail, its transcript read from the record.
  await row.click();
  await expect(list).toHaveCount(0, { timeout: 30_000 });
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByText("The changelog is tidy.")).toBeVisible({ timeout: 30_000 });
  await expect(rail.locator("[data-session-id]")).toHaveCount(1);
  await ersa.shot("resumed");
});
