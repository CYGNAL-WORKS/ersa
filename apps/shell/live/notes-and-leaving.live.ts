import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { settled } from "../e2e/settled";
import { expect, otherWindow, test } from "./harness";
import { heldPartWay, heldSize, holdNextEase, holdNextExit, letEaseGo, letGo } from "./held";

// The six places #480 found jumping, in the running window (DESIGN.md, Motion: nothing pops in; things leave the way
// they came): the arrangement note, the rail's other notes, a tile archived away under Show active, a sessions-page
// row's project name, the composer's status line, and a tile sliding as it is renamed or as its menu closes. Each
// motion is held part-way as it starts, so its screenshot, in light and in dark, shows it moving; then let go. With
// reduced motion each comes and goes at once. Core is made to refuse a change by holding its database for longer
// than Core waits on it.

// motion-ease-out does most of its moving early: a tenth of the way in time is well short of the end.
const EARLY = 1 / 10;

/** Saves a screenshot in light and in dark, leaving the window light. */
async function bothThemes(ersa: { page: Page; shot(name: string): Promise<void> }, name: string) {
  await ersa.shot(`${name}-light`);
  await ersa.page.emulateMedia({ colorScheme: "dark" });
  await ersa.shot(`${name}-dark`);
  await ersa.page.emulateMedia({ colorScheme: "light" });
}

/** Holds, half-way, the fade of the next element the rail's reorder puts back to fade out where it sat. */
async function holdNextGhost(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { held?: Element };
    w.held = undefined;
    const watch = new MutationObserver(() => {
      const ghost = document.querySelector(".rail-tree > [data-leaving]");
      const going = ghost?.getAnimations() ?? [];
      if (!ghost || going.length === 0) return;
      for (const a of going) {
        a.pause();
        a.currentTime = Number(a.effect?.getComputedTiming().duration) / 2;
      }
      w.held = ghost;
      watch.disconnect();
    });
    watch.observe(document.body, { subtree: true, childList: true });
  });
}

/** Holds, a fifth of the way, the next slide by place of a tile the rail's reorder starts. */
async function holdNextSlideByPlace(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { held?: Element };
    w.held = undefined;
    const watch = new MutationObserver(() => {
      const tile = document.querySelector("[data-sliding-top]");
      const going = tile?.getAnimations() ?? [];
      if (!tile || going.length === 0) return;
      for (const a of going) {
        a.pause();
        a.currentTime = Number(a.effect?.getComputedTiming().duration) / 5;
      }
      w.held = tile;
      watch.disconnect();
    });
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-sliding-top"] });
  });
}

/** Lets what is held play on to its end. */
async function letHeldGo(page: Page) {
  await page.evaluate(() => {
    for (const a of (window as unknown as { held: Element }).held.getAnimations()) a.play();
  });
}

test("notes, the status line and leaving tiles move as the design says, and at once with reduced motion", async ({ ersa }) => {
  test.setTimeout(420_000);
  const { page } = ersa;
  const rail = page.getByRole("navigation", { name: "Rail" });

  // A repository, so a session runs in a worktree of its own, and a second worktree can be made from another window.
  const repo = path.join(ersa.dir, "notes");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "live@example.com");
  git("config", "user.name", "Live check");
  writeFileSync(path.join(repo, "README.md"), "notes\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(repo);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  const words = page.getByRole("textbox", { name: "Message" });
  await expect(words).toBeEnabled({ timeout: 60_000 });

  // 5. The status line: "Starting the backend…" leaves the way it came once the backend has started.
  await holdNextExit(page, ".composer-status-frame");
  await words.fill("hello");
  await words.press("Enter");
  await heldPartWay(page);
  await bothThemes(ersa, "status-line-leaving");
  await letGo(page);
  await expect(page.locator(".composer-status-line")).toHaveCount(0);

  // Sixteen sessions in all, named in order, so the rail sorted by name scrolls.
  const tiles = rail.locator("[data-session-id]");
  await expect(tiles).toHaveCount(1, { timeout: 60_000 });
  const listed = (await otherWindow(ersa.label, "session.list", null)) as { id: string; workspace_id: string; backend: string }[];
  const first = listed[0]!;
  await otherWindow(ersa.label, "session.set_title", { id: first.id, title: "Note 01" });
  for (let n = 2; n <= 16; n++) {
    const made = (await otherWindow(ersa.label, "session.create", { workspace_id: first.workspace_id, backend: first.backend })) as { id: string };
    await otherWindow(ersa.label, "session.set_title", { id: made.id, title: `Note ${String(n).padStart(2, "0")}` });
  }
  await expect(tiles).toHaveCount(16, { timeout: 60_000 });
  const arrange = rail.getByRole("button", { name: "Arrange sessions" });
  await arrange.click();
  await page.getByRole("menuitem", { name: /^Sort by/ }).click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await settled(page);
  const tile = (title: string) => tiles.filter({ hasText: title });

  // 3. A tile archived under Show active fades out where it sat as the tiles below slide up.
  await tile("Note 02").getByRole("button", { name: "More for Note 02" }).click();
  await holdNextGhost(page);
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { held?: Element }).held)), { timeout: 30_000 }).toBe(true);
  await expect(page.locator(".rail-tree > [data-leaving]")).toContainText("Note 02");
  await bothThemes(ersa, "archived-tile-leaving");
  await letHeldGo(page);
  await expect(page.locator(".rail-tree > [data-leaving]")).toHaveCount(0);
  await expect(tiles).toHaveCount(15);

  // 6. A tile renamed with focus on it, in a rail sorted by name, stays in view as it slides to its new place.
  await tile("Note 03").getByRole("button", { name: "More for Note 03" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Zebra");
  await page.keyboard.press("Enter");
  await expect(tile("Zebra")).toHaveCount(1, { timeout: 30_000 });
  await settled(page);
  const inView = async (title: string) => {
    const box = (await tile(title).boundingBox())!;
    const shown = (await page.locator(".rail-tree").evaluate((el) => {
      let at: HTMLElement | null = el as HTMLElement;
      while (at && at.scrollHeight <= at.clientHeight) at = at.parentElement;
      return (at ?? el).getBoundingClientRect().toJSON();
    })) as DOMRect;
    return box.y >= shown.top - 1 && box.y + box.height <= shown.bottom + 1;
  };
  expect(await inView("Zebra")).toBe(true);
  await bothThemes(ersa, "renamed-tile-in-view");

  // 6. A tile with its menu open slides by its place when another window renames it; its menu closing part-way leaves
  // it sliding from where it was, rather than jumping.
  await tile("Note 04").getByRole("button", { name: "More for Note 04" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await holdNextSlideByPlace(page);
  const four = (await otherWindow(ersa.label, "session.list", null)) as { id: string; title?: string }[];
  await otherWindow(ersa.label, "session.set_title", { id: four.find((s) => s.title === "Note 04")!.id, title: "Yak" });
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { held?: Element }).held)), { timeout: 30_000 }).toBe(true);
  const before = await page.evaluate(() => (window as unknown as { held: Element }).held.getBoundingClientRect().top);
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu")).toHaveCount(0);
  const after = await page.evaluate(() => {
    const el = (window as unknown as { held: HTMLElement }).held;
    return { top: el.getBoundingClientRect().top, position: getComputedStyle(el).position };
  });
  expect(after).toEqual({ top: before, position: "relative" });
  await bothThemes(ersa, "menu-closed-mid-slide");
  await letHeldGo(page);
  await expect(page.locator("[data-sliding-top]")).toHaveCount(0);

  // Core is made to refuse: its database held, a write waits until Core gives up on it.
  const db = new DatabaseSync(path.join(ersa.dir, "data", "ersa.db"));
  const hold = () => db.exec("BEGIN EXCLUSIVE");
  const release = () => db.exec("COMMIT");

  // 1. The arrangement note: a refused collapse. The note fades in while its room eases open, so the headings and
  // tiles below move down by the ease.
  const toggle = rail.locator("li.rail-project .rail-heading-toggle");
  await holdNextEase(page, ".rail-tree > .rail-notes", EARLY);
  hold();
  await toggle.click();
  const opening = await heldSize(page, "height");
  release();
  expect(opening).toBeGreaterThan(0);
  await expect(page.locator(".rail-tree > .rail-notes .rail-note")).toContainText("Ersa couldn't save that change to the rail.");
  await bothThemes(ersa, "arrangement-note-arriving");
  await letEaseGo(page);
  // Changed again, it leaves the way it came, fading where it sat as its room closes around it.
  await holdNextExit(page, ".rail-tree > .rail-notes > .rail-note");
  await toggle.click();
  await heldPartWay(page);
  await bothThemes(ersa, "arrangement-note-leaving");
  await letGo(page);
  await toggle.click();
  await settled(page);

  // 2. The trust note: "Saving…" while Core holds the change, then a refusal beneath it; the note folds away with its
  // words still drawn.
  const more = rail.getByRole("button", { name: "More for notes" });
  await more.click();
  hold();
  await page.getByRole("menuitem", { name: "Don't trust" }).click();
  await expect(page.locator(".rail-project-note-text")).toHaveText("Saving…");
  // Once it has opened, the next ease is its folding away.
  await settled(page);
  await holdNextEase(page, ".rail-project-note", EARLY);
  const folding = await heldSize(page, "height");
  release();
  expect(folding).toBeGreaterThan(0);
  await expect(page.locator(".rail-project-note-text")).toHaveText("Saving…");
  await bothThemes(ersa, "trust-note-folding");
  await letEaseGo(page);
  const refusal = page.locator(".rail-project > .rail-notes > .rail-note");
  await expect(refusal).toContainText("Ersa can't change this project's trust.");
  // Tried again, the refusal leaves the way it came.
  await holdNextExit(page, ".rail-project > .rail-notes > .rail-note");
  await more.click();
  await page.getByRole("menuitem", { name: "Don't trust" }).click();
  await heldPartWay(page);
  await bothThemes(ersa, "refusal-leaving");
  await letGo(page);
  await expect(refusal).toHaveCount(0);
  db.close();

  // 4. A sessions-page row whose workspace is read after it is drawn: its project name fades in as its width eases
  // open, so the mark beside it moves aside by the ease.
  await arrange.click();
  await page.getByRole("menuitem", { name: "View all" }).click();
  const projectId = ((await otherWindow(ersa.label, "project.list", null)) as { id: string }[])[0]!.id;
  const workspace = (await otherWindow(ersa.label, "workspace.create", { project_id: projectId })) as { id: string };
  await holdNextEase(page, ".sessions-page-project", EARLY);
  const late = (await otherWindow(ersa.label, "session.create", { workspace_id: workspace.id, backend: first.backend })) as { id: string };
  const arriving = await heldSize(page, "width");
  const row = page.locator(`.sessions-page-row[data-session-id="${late.id}"]`);
  await expect(row.locator(".sessions-page-project")).toHaveText("notes");
  await bothThemes(ersa, "project-name-arriving");
  await letEaseGo(page);
  expect(arriving).toBeLessThan((await row.locator(".sessions-page-project").boundingBox())!.width);

  // With reduced motion on, a tile archived away goes at once: nothing is left fading.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tile("Note 05").getByRole("button", { name: "More for Note 05" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(tile("Note 05")).toHaveCount(0);
  await expect(page.locator(".rail-tree > [data-leaving]")).toHaveCount(0);
  await bothThemes(ersa, "reduced-motion-gone");
});
