import { mkdirSync } from "node:fs";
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
