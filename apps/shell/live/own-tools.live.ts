import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { addProject, expect, test } from "./harness";

// Ersa's own tools in an Antigravity session (#1105; FLOW-CO-WORK, What is Ersa's) in the running app, against a real
// Core and the stand-ins for both CLIs: the agent asks for the person's sessions, the person is asked first, and the
// answer names the Claude Code session beside it.
test.use({ antigravity: true });

test("an Antigravity session lists the person's sessions once the person allows it", async ({ ersa }) => {
  const { page } = ersa;
  const folder = path.join(ersa.dir, "own-tools");
  mkdirSync(folder);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addProject(ersa, folder);
  const rail = page.getByRole("navigation", { name: "Rail" });
  const screen = page.getByRole("region", { name: "New session" });
  const backend = screen.getByRole("button", { name: /^Backend:/ });
  const words = page.getByRole("textbox", { name: "Message" });
  const transcript = page.getByRole("region", { name: "Transcript" });

  await expect(backend).toHaveAccessibleName("Backend: Claude Code", { timeout: 60_000 });
  await words.fill("play short");
  await words.press("Enter");
  await expect(transcript).toBeVisible({ timeout: 60_000 });
  const claude = await rail.locator("[data-session-id]").first().getAttribute("data-session-id");

  await rail.getByRole("button", { name: "New session" }).first().click();
  await backend.click();
  await page.getByRole("listbox", { name: "Backend" }).getByRole("option", { name: /Antigravity/ }).click();
  await words.fill("With the tools of the ersa tool server, make only these calls, each once: list_sessions.");
  await words.press("Enter");
  // The shelf's request, as for any tool: Ersa answers none for its own.
  const allow = transcript.getByRole("button", { name: "Allow", exact: true });
  await expect(allow).toBeVisible({ timeout: 60_000 });
  await ersa.shot("asked");
  await allow.click();
  await expect(transcript).toContainText("Done.", { timeout: 60_000 });
  await transcript.getByRole("button", { name: /mcp_ersa_list_sessions/ }).first().click();
  await expect(transcript).toContainText(claude!);
  await expect(transcript).toContainText("project own-tools, claude-code");
  await ersa.shot("listed");
});

// #1106: the new session runs on Antigravity too, under the name its starting session gave it, and its tile sits
// beneath that one's.
test("an Antigravity session starts another in a workspace of its own", async ({ ersa }) => {
  const { page } = ersa;
  const folder = path.join(ersa.dir, "co-work");
  mkdirSync(folder);
  // Only a git project has isolated workspaces to give.
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "live@example.com");
  git("config", "user.name", "Live check");
  writeFileSync(path.join(folder, "README.md"), "co-work\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addProject(ersa, folder);
  const rail = page.getByRole("navigation", { name: "Rail" });
  const backend = page.getByRole("region", { name: "New session" }).getByRole("button", { name: /^Backend:/ });
  const words = page.getByRole("textbox", { name: "Message" });
  const transcript = page.getByRole("region", { name: "Transcript" });
  await expect(backend).toHaveAccessibleName("Backend: Claude Code", { timeout: 60_000 });
  await backend.click();
  await page.getByRole("listbox", { name: "Backend" }).getByRole("option", { name: /Antigravity/ }).click();
  await words.fill("With the tools of the ersa tool server, make only these calls, each once: start_session with the title Helper.");
  await words.press("Enter");
  const allow = transcript.getByRole("button", { name: "Allow", exact: true });
  await expect(allow).toBeVisible({ timeout: 60_000 });
  await allow.click();
  await expect(transcript).toContainText("Done.", { timeout: 60_000 });
  const count = rail.getByRole("button", { name: "1 started session" });
  await expect(count).toBeVisible();
  const beneath = page.locator(`[id="${await count.getAttribute("aria-controls")}"]`);
  await expect(beneath.locator("[data-session-id]", { hasText: "Helper" })).toHaveCount(1);
  await transcript.getByRole("button", { name: /mcp_ersa_start_session/ }).first().click();
  await expect(transcript).toContainText("The person can follow it in Ersa.");
  await ersa.shot("started-beneath");
  // Its first message reached it, and its name stayed.
  await beneath.locator("[data-session-id]", { hasText: "Helper" }).click();
  await expect(transcript.getByRole("group", { name: "You" })).toHaveText("Say hello", { timeout: 60_000 });
  await expect(page.locator(".session-heading")).toContainText("Helper");
  await ersa.shot("helper");
});
