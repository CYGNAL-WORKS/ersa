import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { expect, test } from "./harness";

// The Resume list with real Claude Code (#705; FLOW-RESUME-SESSION-R34, R35, R37): a session the CLI ran in a
// project's folder, which Ersa holds no session for, is on the Resume list, and choosing it shows its transcript with
// nothing started. Until #706 the rail's own reading of the sessions still adds such a session, so the CLI runs only
// after the project is added and its sessions read, and nothing reads them again before the list is opened.
test.use({ backend: "claude" });

test("a session the CLI ran in a project's folder is on the Resume list, and choosing it opens it with nothing started", async ({ ersa }) => {
  test.setTimeout(300_000);
  const folder = path.join(ersa.dir, "resume-check");
  mkdirSync(folder);

  const page = ersa.page;
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  const rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.getByText("resume-check", { exact: true }).first()).toBeVisible({ timeout: 30_000 });

  // The CLI's own run, in print mode, as outside-sessions.live.ts runs it: one reply, no tools. Its record is given
  // the entrypoint a run typed at the CLI's prompt records, since the backend's own list hides print-mode runs.
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name === "CLAUDECODE" || name.startsWith("CLAUDE_CODE_") || name === "CLAUDE_AGENT_SDK_VERSION") delete env[name];
  }
  const run = spawnSync('claude -p "Reply with only the word resumed."', { cwd: folder, env, shell: true, encoding: "utf8", timeout: 120_000 });
  expect(run.status, run.stderr).toBe(0);
  const records = path.join(homedir(), ".claude", "projects", folder.replace(/[^A-Za-z0-9]/g, "-"));
  const [record] = readdirSync(records).filter((f) => f.endsWith(".jsonl"));
  const recordPath = path.join(records, record!);
  writeFileSync(recordPath, readFileSync(recordPath, "utf8").replaceAll('"entrypoint":"sdk-cli"', '"entrypoint":"cli"'));

  await rail.getByRole("button", { name: "Arrange sessions" }).click();
  await page.getByRole("menuitem", { name: "Resume a session" }).click();
  const list = page.locator(".resume-list");
  await expect(list.getByRole("heading", { name: "Resume a session" })).toBeVisible();
  await expect(list.getByRole("searchbox", { name: "Search sessions to resume" })).toBeFocused();
  const row = list.getByRole("button", { name: /word resumed/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("resume-check");
  await ersa.shot("listed");

  await row.click();
  await expect(list).toHaveCount(0, { timeout: 30_000 });
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript.getByText("resumed", { exact: true })).toBeVisible({ timeout: 60_000 });
  // Nothing started: the session is in the rail, not working, and the record holds the CLI's turn alone.
  const tile = rail.locator('.session[aria-current="true"]');
  await expect(tile).toContainText(/word resumed/);
  await expect(tile).not.toContainText(/Working|Starting/);
  await ersa.shot("opened");
  expect(readdirSync(records).filter((f) => f.endsWith(".jsonl"))).toEqual([record]);
});
