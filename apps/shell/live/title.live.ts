import { mkdirSync } from "node:fs";
import path from "node:path";
import { addProject, expect, otherWindow, test } from "./harness";

// A session's title in the running window with real Claude Code (#329; PROTO-CORE-API-R83, R84): a new session's tile
// shows the name the backend generated during its first turn, with no reload, and a rename from another client shows at
// once, on the tile and in the transcript header.
test.use({ backend: "claude" });

test("a new session's generated name and a rename from another window show without a reload", async ({ ersa }) => {
  test.setTimeout(300_000);
  const { page } = ersa;
  const folder = path.join(ersa.dir, "title-check");
  mkdirSync(folder);
  const rail = page.getByRole("navigation", { name: "Rail" });

  await addProject(ersa, folder);

  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("Write a short haiku about lighthouses. Do not use any tools.");
  await words.press("Enter");

  // The backend names the session during its first turn; the tile shows it with nothing reloaded.
  const tile = rail.locator("[data-session-id]").first();
  await expect(tile).toBeVisible({ timeout: 120_000 });
  await expect(tile).not.toContainText("Untitled session", { timeout: 120_000 });
  await ersa.shot("generated-name");
  const id = await tile.getAttribute("data-session-id");

  // Renamed from another window: this window shows it at once, on the tile and in the header.
  await otherWindow(ersa.label, "session.set_title", { id, title: "Renamed elsewhere" });
  await expect(tile).toContainText("Renamed elsewhere", { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Renamed elsewhere" })).toBeVisible();
  await ersa.shot("renamed-elsewhere");
});
