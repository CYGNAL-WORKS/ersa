import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "./harness";
import { encodeCwd } from "./real-claude";

// An install from before Ersa listed only its own sessions (#707; FLOW-RESUME-SESSION-R31): its store holds sessions an
// earlier Core stored from the backend's records. Three conversations had in the CLI are made sessions from the Resume
// list; one is pinned and one written to; then, with Ersa closed, the store is made what that earlier Core wrote (the
// mark on all three, schema 15). On the next start the pinned one and the one written to stay in the rail, and the one
// never touched leaves it and is offered on the Resume list again, its record untouched. With the stand-in backend,
// whose records go to the test's own folder (`CLAUDE_CONFIG_DIR`).

/** A record of a conversation had in the CLI at the keyboard, filed for `cwd` under `home` as the CLI files it. */
function writeTerminalRecord(home: string, cwd: string, sessionId: string, prompt: string): string {
  const dir = path.join(home, "projects", encodeCwd(cwd));
  mkdirSync(dir, { recursive: true });
  const entry = (type: string, uuid: string, timestamp: string, message: object) =>
    JSON.stringify({ type, uuid, sessionId, cwd, entrypoint: "cli", timestamp, message });
  const lines = [
    entry("user", "u-1", "2026-11-20T09:00:00.000Z", { role: "user", content: prompt }),
    entry("assistant", "a-1", "2026-11-20T09:00:05.000Z", {
      id: "msg-1",
      role: "assistant",
      type: "message",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "Done." }],
    }),
  ];
  const file = path.join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

test("an install from before keeps the sessions a person made their own, and offers the rest to resume", async ({ ersa }) => {
  const folder = path.join(ersa.dir, "existing-check");
  mkdirSync(folder);
  const home = path.join(ersa.dir, "claude");
  const conversations = {
    pinned: "Pinned in Ersa",
    written: "Written to in Ersa",
    untouched: "Never touched in Ersa",
  };
  const records = [
    writeTerminalRecord(home, folder, "1a2b3c4d-0000-4a00-8000-000000000001", conversations.pinned),
    writeTerminalRecord(home, folder, "1a2b3c4d-0000-4a00-8000-000000000002", conversations.written),
    writeTerminalRecord(home, folder, "1a2b3c4d-0000-4a00-8000-000000000003", conversations.untouched),
  ];

  let page = ersa.page;
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  let rail = page.getByRole("navigation", { name: "Rail" });
  await expect(rail.getByText("existing-check", { exact: true }).first()).toBeVisible({ timeout: 30_000 });

  /** Opens the Resume list and waits for its rows to be read. */
  const openResumeList = async () => {
    await rail.getByRole("button", { name: "Arrange sessions" }).click();
    const item = page.getByRole("menuitem", { name: "Resume a session" });
    await item.click();
    await expect(item).toHaveCount(0);
    const list = page.locator(".resume-list");
    await expect(list.getByRole("heading", { name: "Resume a session" })).toBeVisible();
    return list;
  };

  // Each conversation chosen from the Resume list becomes a session in the rail.
  for (const [n, title] of Object.values(conversations).entries()) {
    const list = await openResumeList();
    const row = list.getByRole("button", { name: new RegExp(title) });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    await expect(list).toHaveCount(0, { timeout: 30_000 });
    await expect(rail.locator("[data-session-id]")).toHaveCount(n + 1, { timeout: 30_000 });
  }
  const tile = (title: string) => rail.locator("[data-session-id]", { hasText: title });
  /** Opens a tile's menu, where Pin and Unpin are. */
  const openMenu = async (title: string) => {
    await tile(title).hover();
    await tile(title).getByRole("button", { name: /^More for / }).click();
  };
  /** The tile's menu offers Unpin, so the session is pinned. */
  const expectPinned = async (title: string) => {
    await openMenu(title);
    const unpin = page.getByRole("menuitem", { name: "Unpin", exact: true });
    await expect(unpin).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(unpin).toHaveCount(0);
  };

  // One pinned.
  await openMenu(conversations.pinned);
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expectPinned(conversations.pinned);

  // One written to: Ersa runs it, so the app log holds a fact for it once its backend starts.
  const writtenId = await tile(conversations.written).getAttribute("data-session-id");
  await tile(conversations.written).locator(".session").click();
  const words = page.getByRole("textbox", { name: "Message" });
  await words.fill("A message from Ersa");
  await words.press("Enter");
  const appLog = () => {
    const file = path.join(ersa.dir, "data", "app-log.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  await expect.poll(() => appLog().includes(`"session_id":"${writtenId}"`), { timeout: 30_000 }).toBe(true);
  await ersa.shot("before");

  // Closed, and the store made what a Core from before the change wrote: every session marked as stored from the
  // backend's records, at schema 15, without what later migrations add (migration 17's starting session, whose trigger
  // goes first, since SQLite won't drop a column a trigger names).
  await ersa.restart((dataDir) => {
    const db = new DatabaseSync(path.join(dataDir, "ersa.db"));
    db.exec(
      `ALTER TABLE sessions ADD COLUMN started_elsewhere INTEGER NOT NULL DEFAULT 0 CHECK (started_elsewhere IN (0, 1));
       UPDATE sessions SET started_elsewhere = 1;
       DROP TRIGGER sessions_started_by_cleared;
       ALTER TABLE sessions DROP COLUMN started_by;
       PRAGMA user_version = 15;`,
    );
    db.close();
  });
  page = ersa.page;
  rail = page.getByRole("navigation", { name: "Rail" });

  // The pinned one and the one written to stay; the one never touched has left the rail.
  await expect(tile(conversations.pinned)).toBeVisible({ timeout: 30_000 });
  await expect(tile(conversations.written)).toBeVisible();
  await expect(rail.locator("[data-session-id]")).toHaveCount(2);
  await expectPinned(conversations.pinned);
  await ersa.shot("after");

  // It is offered on the Resume list again, alone; every record is still there.
  const list = await openResumeList();
  await expect(list.getByRole("button", { name: new RegExp(conversations.untouched) })).toBeVisible({ timeout: 30_000 });
  await expect(list.getByRole("button", { name: new RegExp(conversations.pinned) })).toHaveCount(0);
  await expect(list.getByRole("button", { name: new RegExp(conversations.written) })).toHaveCount(0);
  for (const record of records) expect(existsSync(record), record).toBe(true);
  // A copy of the store as it stood is kept beside it.
  expect(existsSync(path.join(ersa.dir, "data", "ersa.db.v15.bak"))).toBe(true);
  await ersa.shot("offered");
});
