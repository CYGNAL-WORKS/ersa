import { mkdirSync } from "node:fs";
import path from "node:path";
import { addProject, expect, test } from "./harness";

// A change of an Antigravity session's permission mode during a turn (#1138; FLOW-NEW-SESSION-R63) in the running app,
// against a real Core and the stand-in for its CLI, whose turn waits on a permission request: the status line says
// which mode the turn still follows until the turn ends.
test.use({ antigravity: true });

test("a permission mode chosen during an Antigravity turn is said to start when the turn ends", async ({ ersa }) => {
  const { page } = ersa;
  const folder = path.join(ersa.dir, "mode-waits");
  mkdirSync(folder);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addProject(ersa, folder);

  const screen = page.getByRole("region", { name: "New session" });
  const backend = screen.getByRole("button", { name: /^Backend:/ });
  await expect(backend).toHaveAccessibleName("Backend: Claude Code", { timeout: 60_000 });
  await backend.click();
  await page.getByRole("listbox", { name: "Backend" }).getByRole("option", { name: /Antigravity/ }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("Run `echo ersa`");
  await words.press("Enter");
  const transcript = page.getByRole("region", { name: "Transcript" });
  const allow = transcript.getByRole("button", { name: "Allow", exact: true });
  await expect(allow).toBeVisible({ timeout: 60_000 });

  const controls = page.getByRole("group", { name: "Session controls" });
  const mode = controls.getByRole("button", { name: /^Permission mode:/ });
  await expect(mode).toHaveAccessibleName("Permission mode: Default");
  const line = page.getByText("Auto starts when this turn ends. Until then, Default applies.");
  await expect(line).toHaveCount(0);
  await mode.click();
  await page.getByRole("option", { name: "Auto", exact: true }).click();
  await expect(mode).toHaveAccessibleName("Permission mode: Auto", { timeout: 30_000 });
  await expect(line).toBeVisible();
  await ersa.shot("mode-waits");

  await allow.click();
  await expect(transcript).toContainText("hello", { timeout: 60_000 });
  await expect(line).toHaveCount(0);
  await expect(mode).toHaveAccessibleName("Permission mode: Auto");
  await ersa.shot("turn-ended");
});
