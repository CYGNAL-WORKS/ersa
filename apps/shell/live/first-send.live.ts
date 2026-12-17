import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// A new session's first send in the running window (FLOW-NEW-SESSION-R57 to R59; docs/design/COMPOSER.md, The first
// send), with the stand-in backend held at its start by a file in the project's folder: at the press the wordmark fades
// out, the composer's column moves to the foot and the message leaves the box, standing above it as a sent message with
// the start row beneath it saying the session is starting, while the box, empty, keeps focus and takes typing and the
// status line says nothing of the start; the session's transcript then shows with the column and the message already in
// place, the start row fading out and the reply coming in as streaming prose, and the words typed meanwhile in the
// session's composer. A start made to fail carries the column back beneath the wordmark, the message back in the box
// ahead of what was typed and the reason above it. With reduced motion, everything is in place at once.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });
const screenOf = (page: Page) => page.getByRole("region", { name: "New session" });

/** Adds a folder as a trusted project from the screen shown with no project; returns the folder. */
async function addProject(ersa: { page: Page; dir: string; answerDialog: (answer: string) => Promise<unknown> }, name: string) {
  const { page } = ersa;
  const folder = path.join(ersa.dir, name);
  mkdirSync(folder);
  await page.getByRole("button", { name: "Project: Choose a folder" }).click();
  const added = ersa.answerDialog(folder);
  await page.getByRole("option", { name: /Add project…/ }).click();
  await added;
  await page.getByRole("button", { name: "Trust", exact: true }).click();
  await expect(rail(page).getByRole("button", { name: /^New session in / })).toBeVisible();
  return folder;
}

/** What the stand-in does as a session in `folder` starts: waits (`hold`), starts (`go`) or fails (`fail`). */
const gate = (folder: string, said: "hold" | "go" | "fail") => writeFileSync(path.join(folder, "ersa-stand-in-start"), said);

/** Opens the new-session screen and writes `text` in its box. */
async function compose(page: Page, text: string) {
  await rail(page).getByRole("button", { name: /^New session in / }).click();
  const words = screenOf(page).getByRole("textbox", { name: "Message" });
  await expect(words).toBeVisible();
  await words.fill(text);
  return words;
}

/**
 * Holds the screen's motions (the column's carry and the wordmark's fade) at `share` of their time, once the carry has
 * started: the first frame after the press, or at once when it runs already. Resolves once held.
 */
const holdCarry = (page: Page, share: number) =>
  page.evaluate(
    (share) =>
      new Promise<void>((done, fail) => {
        const until = performance.now() + 10_000;
        const look = () => {
          const screen = document.querySelector(".new-session");
          const column = document.querySelector(".new-session-start");
          // The carry is the module's Web Animation, not a CSS one.
          const carry = column?.getAnimations().find((a) => !("animationName" in a) && !("transitionProperty" in a));
          if (screen && carry) {
            // Reading a style starts the wordmark's fade, which the stylesheet gives it, so it is there to hold.
            getComputedStyle(screen.querySelector(".new-session-wordmark") ?? screen).opacity;
            for (const a of screen.getAnimations({ subtree: true })) {
              a.pause();
              a.currentTime = Number(a.effect?.getComputedTiming().duration) * share;
            }
            return done();
          }
          if (performance.now() > until) return fail(new Error("the column's carry never started"));
          requestAnimationFrame(look);
        };
        look();
      }),
    share,
  );

/** Lets the held motions play on to their ends. */
const letGo = (page: Page) =>
  page.evaluate(() => {
    for (const a of document.querySelector(".new-session")?.getAnimations({ subtree: true }) ?? []) a.play();
  });

/** Where the box shows on the page, to compare the screen's at the foot with the session's. */
const boxRect = (page: Page) =>
  page.evaluate(() => {
    const r = document.querySelector(".composer-box")!.getBoundingClientRect();
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  });

/** The motions still running under `selector`, as how many; a loop, such as the starting ring's turn, is left out. */
const running = (page: Page, selector: string) =>
  page.evaluate(
    (selector) =>
      (document.querySelector(selector)?.getAnimations({ subtree: true }) ?? []).filter(
        (a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity,
      ).length,
    selector,
  );

for (const theme of ["light", "dark"] as const) {
  test(`the first send carries the composer to the foot, and the session takes its place there, in ${theme}`, async ({ ersa }) => {
    test.setTimeout(240_000);
    const { page } = ersa;
    await page.emulateMedia({ colorScheme: theme });
    const folder = await addProject(ersa, `first-send-${theme}`);
    gate(folder, "hold");
    const words = await compose(page, "play live");
    const before = await boxRect(page);

    // At the press: the column has just begun to move, the wordmark to fade, the message to fade in above, and the box
    // is empty.
    await words.press("Enter");
    await holdCarry(page, 0.04);
    await expect(screenOf(page)).toHaveAttribute("data-sent", "");
    await expect(words).toHaveValue("");
    const sent = page.locator(".new-session-sent .transcript-user");
    await expect(sent).toHaveText("play live");
    // The project folder is not a repository: the start row says the session is starting from the press.
    const startRow = page.locator(".transcript-start-row");
    await expect(startRow).toHaveText("Starting session…");
    await ersa.shot(`${theme}-at-the-press`);
    // Part-way.
    await holdCarry(page, 0.3);
    const wordmark = await page.evaluate(() => Number(getComputedStyle(document.querySelector(".new-session-wordmark")!).opacity));
    expect(wordmark).toBeGreaterThan(0);
    expect(wordmark).toBeLessThan(1);
    const partWay = await boxRect(page);
    expect(partWay.top).toBeGreaterThan(before.top);
    // The box keeps focus and takes typing while the column moves.
    await expect(words).toBeFocused();
    await page.keyboard.type("and the tests");
    await ersa.shot(`${theme}-part-way`);

    // Waiting at the foot, the start row saying the session is starting and the status line saying nothing of it.
    await letGo(page);
    await expect.poll(() => running(page, ".new-session")).toBe(0);
    await expect(startRow).toBeVisible();
    await expect(screenOf(page).locator(".composer-status-line")).toHaveCount(0);
    await expect(screenOf(page).getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(words).toHaveValue("and the tests");
    // The message stands above the box, not on it: the bubble's foot is above the column's top.
    const bubbleFoot = await sent.evaluate((el) => el.getBoundingClientRect().bottom);
    const sentAt = await sent.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, right: r.right };
    });
    expect(bubbleFoot).toBeLessThan((await boxRect(page)).top);
    const atFoot = await boxRect(page);
    expect(atFoot.top).toBeGreaterThan(partWay.top);
    expect(atFoot.width).toBeCloseTo(before.width, 1);
    expect(atFoot.left).toBeCloseTo(before.left, 1);
    await ersa.shot(`${theme}-start-row`);

    // The backend starts: the session's transcript shows with the column already in place. What moves in its box as it
    // takes the screen's place is watched from the first frame: its glow must not dip and fade back in.
    await page.evaluate(() => {
      const w = window as unknown as { handOver?: string[] };
      const watch = new MutationObserver(() => {
        const box = document.querySelector(".stage .transcript ~ * .composer-box, .stage .composer-box");
        if (!document.querySelector(".transcript") || !box) return;
        watch.disconnect();
        getComputedStyle(box).boxShadow;
        w.handOver = box.getAnimations().map((a) => ("transitionProperty" in a ? String(a.transitionProperty) : "animation"));
      });
      watch.observe(document.body, { subtree: true, childList: true });
    });
    gate(folder, "go");
    const transcript = page.getByRole("region", { name: "Transcript" });
    await expect(transcript).toBeVisible({ timeout: 60_000 });
    const inSession = await boxRect(page);
    expect(await page.evaluate(() => (window as unknown as { handOver?: string[] }).handOver)).toEqual([]);
    expect(inSession.top).toBeCloseTo(atFoot.top, 0);
    expect(inSession.left).toBeCloseTo(atFoot.left, 1);
    expect(inSession.width).toBeCloseTo(atFoot.width, 1);
    // Its header fades in as a page does; the first message stands where it stood on the screen and does not fade in
    // again.
    const header = await page.evaluate(() => getComputedStyle(document.querySelector(".transcript-header")!).animationName);
    expect(header).toBe("motion-fade");
    const first = transcript.locator(".transcript-user").first();
    await expect(first).toHaveText("play live");
    await expect(first).not.toHaveAttribute("data-arrived", "");
    const inTranscript = await first.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, right: r.right };
    });
    expect(inTranscript.top).toBeCloseTo(sentAt.top, 0);
    expect(inTranscript.right).toBeCloseTo(sentAt.right, 0);
    await ersa.shot(`${theme}-hand-over`);
    // The start row gives way once the transcript shows.
    await expect(transcript.locator(".transcript-start-room:not([data-leaving])")).toHaveCount(0, { timeout: 60_000 });
    // The words written meanwhile, in the session's composer, which has focus.
    const sessionWords = page.getByRole("textbox", { name: "Message" });
    await expect(sessionWords).toHaveValue("and the tests");
    await expect(sessionWords).toBeFocused();
    // Typing goes on after the words, not before them.
    await page.keyboard.type(" now");
    await expect(sessionWords).toHaveValue("and the tests now");
    // The reply streams in, fading piece by piece.
    await expect(transcript.locator(".agent-text-arrived").first()).toBeAttached({ timeout: 60_000 });
    await ersa.shot(`${theme}-reply-streaming`);
  });
}

test("a start that fails before the session exists carries the column back beneath the wordmark", async ({ ersa }) => {
  test.setTimeout(240_000);
  const { page } = ersa;
  const folder = await addProject(ersa, "first-send-fails");
  gate(folder, "hold");
  const words = await compose(page, "Fix the build");
  const before = await boxRect(page);
  await words.press("Enter");
  await expect(screenOf(page)).toHaveAttribute("data-sent", "");
  await expect.poll(() => running(page, ".new-session")).toBe(0);
  await page.keyboard.type("and the tests");
  gate(folder, "fail");
  // Back beneath the wordmark as it fades in, the message back in the box ahead of what was typed, and the reason
  // above it; the message no longer stands above.
  await expect(screenOf(page)).not.toHaveAttribute("data-sent", "", { timeout: 60_000 });
  await expect(screenOf(page).getByRole("alert")).toContainText("This stand-in was told not to start.");
  await expect(words).toHaveValue("Fix the build\nand the tests");
  await expect(page.locator(".new-session-sent")).toHaveCount(0);
  await expect.poll(() => running(page, ".new-session")).toBe(0);
  const back = await boxRect(page);
  expect(back.top).toBeCloseTo(before.top, 0);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".new-session-wordmark")!).opacity)).toBe("1");
  await ersa.shot("failed-start-back-beneath-the-wordmark");
});

test("with reduced motion, the first send puts the column at the foot at once", async ({ ersa }) => {
  test.setTimeout(240_000);
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce" });
  const folder = await addProject(ersa, "first-send-reduced");
  gate(folder, "hold");
  const words = await compose(page, "play short");
  const before = await boxRect(page);
  await words.press("Enter");
  await expect(screenOf(page)).toHaveAttribute("data-sent", "");
  // In the next frame, nothing is moving and the column is at the foot.
  const moving = await page.evaluate(
    () =>
      new Promise<number>((done) =>
        requestAnimationFrame(() =>
          done(
            (document.querySelector(".new-session")?.getAnimations({ subtree: true }) ?? []).filter(
              (a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity,
            ).length,
          ),
        ),
      ),
  );
  expect(moving).toBe(0);
  expect((await boxRect(page)).top).toBeGreaterThan(before.top);
  gate(folder, "go");
  await expect(page.getByRole("region", { name: "Transcript" })).toBeVisible({ timeout: 60_000 });
  await ersa.shot("reduced-motion-in-place");
});
