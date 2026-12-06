import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./harness";

// A session starts a session (#851; FLOW-CO-WORK-R01, PROTO-HARNESS-TOOLS-R02): the stand-in, sent `start Helper`,
// calls Ersa's harness tool `start_session` as Claude Code carries a tool call. Core makes a new isolated workspace of
// the project and a session named Helper in it, and the rail shows its tile under the project, while the session the
// person is in stays the active one. In both themes.
// verifies: FLOW-CO-WORK-R01
test("a session's start_session call puts a new tile in the rail without changing the active session", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  // A git repository: only git projects get isolated workspaces.
  const repo = path.join(ersa.dir, "co-work");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "live@example.com");
  git("config", "user.name", "Live check");
  writeFileSync(path.join(repo, "README.md"), "co-work\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");

  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(repo);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();

  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("start Helper");
  await words.press("Enter");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript).toBeVisible({ timeout: 60_000 });
  await expect(transcript.getByRole("group", { name: "You" })).toHaveText("start Helper");

  const rail = page.getByRole("navigation", { name: "Rail" });
  const tiles = rail.locator("[data-session-id]");
  const starter = await tiles.first().getAttribute("data-session-id");
  const helper = rail.locator("[data-session-id]", { hasText: "Helper" });
  await expect(helper).toHaveCount(1, { timeout: 60_000 });
  await expect(tiles).toHaveCount(2);
  expect(await helper.getAttribute("data-session-id")).not.toBe(starter);
  // Both sit under the project's heading.
  const project = rail.locator(".rail-project", { hasText: "co-work" });
  await expect(project.locator("[data-session-id]")).toHaveCount(2);
  // The active session is still the one the person wrote in.
  await expect(transcript.getByRole("group", { name: "You" })).toHaveText("start Helper");
  // Core made a second worktree of the repository for it.
  const worktrees = git("worktree", "list", "--porcelain").split(/\r?\n\r?\n/).filter((entry) => entry.trim() !== "");
  expect(worktrees.length).toBeGreaterThanOrEqual(3);
  await ersa.shot("started-session-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(helper).toBeVisible();
  await ersa.shot("started-session-dark");
});

// Two sessions a session starts sit beneath its tile, inset, and its count says 2; choosing the count collapses them
// out of sight (#874; FLOW-ORGANIZE-SESSIONS-R40, R43). In both themes.
// verifies: FLOW-ORGANIZE-SESSIONS-R40
// verifies: FLOW-ORGANIZE-SESSIONS-R43
test("two start_session calls from one session sit beneath its tile, which counts them and collapses them", async ({ ersa }) => {
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  const repo = path.join(ersa.dir, "co-work");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "live@example.com");
  git("config", "user.name", "Live check");
  writeFileSync(path.join(repo, "README.md"), "co-work\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");

  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(repo);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();

  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("start Helper");
  await words.press("Enter");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(transcript).toBeVisible({ timeout: 60_000 });
  const rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.locator("[data-session-id]", { hasText: "Helper" })).toHaveCount(1, { timeout: 60_000 });
  await words.fill("start Reviewer");
  await words.press("Enter");
  await expect(rail.locator("[data-session-id]", { hasText: "Reviewer" })).toHaveCount(1, { timeout: 60_000 });

  // The starting session's tile counts the two beneath it, which sit in the frame its count controls.
  const count = rail.getByRole("button", { name: "2 started sessions" });
  await expect(count).toBeVisible();
  await expect(count).toHaveAttribute("aria-expanded", "true");
  const beneath = page.locator(`[id="${await count.getAttribute("aria-controls")}"]`);
  await expect(beneath.locator("[data-session-id]")).toHaveCount(2);
  await expect(beneath.locator("[data-session-id]", { hasText: "Helper" })).toBeVisible();
  await expect(beneath.locator("[data-session-id]", { hasText: "Reviewer" })).toBeVisible();
  await ersa.shot("beneath-expanded-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot("beneath-expanded-dark");

  await count.click();
  await expect(count).toHaveAttribute("aria-expanded", "false");
  // Folded away: closed to no height and faded out, out of reach and not read.
  await expect(beneath).toHaveAttribute("inert", "");
  await expect(beneath).toHaveCSS("opacity", "0");
  expect((await beneath.boundingBox())?.height).toBe(0);
  await ersa.shot("beneath-collapsed-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await ersa.shot("beneath-collapsed-light");
});
