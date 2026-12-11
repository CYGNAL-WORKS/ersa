import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";
import { settled } from "../e2e/settled";

// Adding a project from the new-session screen (#182; FLOW-NEW-SESSION-R17 to R19, R27) in the running app, against a
// real Core: the folder dialog is answered from the test, everything else is real.
test("Add project… opens the folder dialog, asks about trust, and cancels leave everything as it was", async ({ ersa }) => {
  const { page } = ersa;
  const stranger = path.join(ersa.dir, "stranger");
  const other = path.join(ersa.dir, "other");
  mkdirSync(stranger);
  mkdirSync(other);

  const screen = page.getByRole("region", { name: "New session" });
  const chip = screen.getByRole("button", { name: /^Project:/ });
  const words = screen.getByRole("textbox", { name: "Message" });
  const question = screen.getByRole("region", { name: /^Trust / });
  await expect(chip).toHaveAccessibleName("Project: Choose a folder");
  await words.fill("Fix the build");
  await ersa.shot("no-project");

  // The dialog canceled: nothing changes (R17).
  await chip.click();
  await expect(screen.getByRole("option", { name: /Add project…/ })).toContainText("Ctrl+O");
  await ersa.shot("chip-open");
  let answered = ersa.answerDialog(null);
  await screen.getByRole("option", { name: /Add project…/ }).click();
  expect((await answered).options).toMatchObject({ directory: true });
  await expect(question).toHaveCount(0);
  await expect(chip).toHaveAccessibleName("Project: Choose a folder");
  await expect(words).toHaveValue("Fix the build");

  // Sending with no project opens the dialog and keeps the message; the trust question canceled changes nothing.
  // The question opens upward: the box and the session controls stay where they were (docs/design/COMPOSER.md).
  const box = await words.boundingBox();
  const controls = await screen.getByRole("group", { name: "Session controls" }).boundingBox();
  answered = ersa.answerDialog(stranger);
  await words.press("Enter");
  await answered;
  await expect(question).toHaveAccessibleName("Trust stranger?");
  expect(await words.boundingBox()).toEqual(box);
  expect(await screen.getByRole("group", { name: "Session controls" }).boundingBox()).toEqual(controls);
  await expect(question).toContainText(stranger);
  // Cancel first, focused, then Trust (R25): Enter cancels.
  await expect(question.getByRole("button")).toHaveText(["Cancel", "Trust"]);
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ersa.shot("trust-question");
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(chip).toHaveAccessibleName("Project: Choose a folder");
  await expect(words).toHaveValue("Fix the build");
  await expect(words).toBeFocused();

  // Ctrl+O, then an arrow to Trust and Enter: the project is added and chosen, and the message waits (R27, R19).
  answered = ersa.answerDialog(stranger);
  await words.press("Control+o");
  await answered;
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(question.getByRole("button", { name: "Trust" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chip).toHaveAccessibleName("Project: stranger");
  await expect(words).toHaveValue("Fix the build");
  await ersa.shot("added-trusted");

  // A second folder, trusted with a click, then the first picked again: it is chosen without the question (R18).
  answered = ersa.answerDialog(other);
  await words.press("Control+o");
  await answered;
  await question.getByRole("button", { name: "Trust" }).click();
  await expect(chip).toHaveAccessibleName("Project: other");
  answered = ersa.answerDialog(stranger);
  await words.press("Control+o");
  await answered;
  await expect(chip).toHaveAccessibleName("Project: stranger");
  await expect(question).toHaveCount(0);
  await chip.click();
  await ersa.shot("found-without-question");
});

// The trust question in windows of every height (#218 merge review). Where the room above the box holds its title,
// folder, answers and the explanation's first paragraph (the safety check), it is capped to that room and the box
// stays put; where it does not, it takes its place in the column, the box moves down and a column taller than the
// window scrolls. Either way the title, folder and answers show together, inside the card and clear of the box, with
// some of the explanation. The sizes are measured: at 1100x540 the room above the one-line box, below the title bar
// and above the backend's line, holds the question; at 1100x470 and below it takes its place in the column.

/** Opens the trust question for a new folder from the project chip, as a pointer would; the first test covers Ctrl+O. */
async function askAbout(ersa: { page: Page; dir: string; answerDialog: (path: string) => Promise<unknown> }, ...within: string[]) {
  // The folder is named stranger, under any folders `within` names.
  const stranger = path.join(ersa.dir, ...within, "stranger");
  mkdirSync(stranger, { recursive: true });
  const screen = ersa.page.getByRole("region", { name: "New session" });
  await screen.getByRole("button", { name: "Project: Choose a folder" }).click();
  const answered = ersa.answerDialog(stranger);
  await screen.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  const question = screen.getByRole("region", { name: "Trust stranger?" });
  await expect(question).toBeVisible();
  // Wait out the opening motion, so the places read are where the question rests.
  await settled(ersa.page);
  return { stranger, question, box: screen.locator(".composer") };
}

/** The question shows its title, folder and answers together in the window as it opens, inside the card and clear of the box. */
async function showsWhole(page: Page, question: Locator, stranger: string, box: Locator) {
  const height = page.viewportSize()!.height;
  const card = (await question.boundingBox())!;
  const boxTop = (await box.boundingBox())!.y;
  const parts = [
    question.getByText("Trust stranger?"),
    question.getByText(stranger),
    question.getByRole("button", { name: "Cancel" }),
    question.getByRole("button", { name: "Trust" }),
  ];
  for (const part of parts) {
    const at = (await part.boundingBox())!;
    expect(at.y, "in the window").toBeGreaterThanOrEqual(0);
    expect(at.y + at.height, "in the window").toBeLessThanOrEqual(height);
    expect(at.y + at.height, "inside the card").toBeLessThanOrEqual(card.y + card.height + 0.5);
    expect(at.y + at.height, "clear of the box").toBeLessThanOrEqual(boxTop);
  }
  expect(card.y + card.height, "the card clear of the box").toBeLessThanOrEqual(boxTop);
  // Whole, edge and corners, within the screen's padding: the room above the box is measured from there.
  const screenTop = await question.evaluate((card) => {
    const screen = card.closest<HTMLElement>(".new-session")!;
    return screen.getBoundingClientRect().top + parseFloat(getComputedStyle(screen).paddingTop);
  });
  expect(card.y, "the card within the screen's padding").toBeGreaterThanOrEqual(screenTop - 0.5);
  // Some of the explanation shows: at least its first paragraph's height.
  const explained = await question.evaluate((card) => {
    const body = card.querySelector<HTMLElement>(".trust-question-body")!;
    return { shown: body.clientHeight, first: (body.firstElementChild as HTMLElement).offsetHeight };
  });
  expect(explained.shown, "the explanation's first paragraph shows").toBeGreaterThanOrEqual(explained.first);
}

for (const [width, height, stays] of [
  [1400, 700, true],
  [1100, 540, true],
  [1100, 470, false],
  [700, 520, false],
  [660, 440, false],
  [640, 400, false],
] as const) {
  test(`the trust question shows its title, folder and answers in a ${width}x${height} window`, async ({ ersa }) => {
    const { page } = ersa;
    await page.setViewportSize({ width, height });
    const before = (await page.locator(".new-session .composer").boundingBox())!;
    const { stranger, question, box } = await askAbout(ersa);
    // Where the room above the box holds the question, it opens over that room and the box stays where it was.
    if (stays) expect(await box.boundingBox()).toEqual(before);
    else expect((await box.boundingBox())!.y).toBeGreaterThan(before.y);
    await showsWhole(page, question, stranger, box);
    await ersa.shot(`trust-question-${width}x${height}`);
  });
}

test("the trust question fits again as the window shrinks, keeping where a tight screen was scrolled to", async ({ ersa }) => {
  const { page } = ersa;
  await page.setViewportSize({ width: 1400, height: 900 });
  const { stranger, question, box } = await askAbout(ersa);
  // Shrunk until the cap binds, then until the question must take its place in the column.
  for (const [width, height] of [
    [1100, 540],
    [640, 400],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(async () => showsWhole(page, question, stranger, box)).toPass({ timeout: 5_000 });
  }
  // Scrolled down to the answers, the screen stays there when it is fitted again.
  const screen = page.locator(".new-session");
  await screen.evaluate((column) => column.scrollTo({ top: column.scrollHeight }));
  const scrolled = await screen.evaluate((column) => column.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  await page.setViewportSize({ width: 640, height: 390 });
  await expect(async () => {
    expect(await screen.evaluate((column) => column.scrollTop)).toBeGreaterThan(0);
    const cancel = (await question.getByRole("button", { name: "Cancel" }).boundingBox())!;
    expect(cancel.y + cancel.height).toBeLessThanOrEqual(390);
  }).toPass({ timeout: 5_000 });
});

// A long folder in the smallest window (#375): the question takes its place in the column and is capped to the
// screen's height, the folder giving up lines and scrolling inside itself rather than pushing the answers out of the
// card or the folder out of view. The cap is measured from where the card rests, not from where its entrance starts
// it, so the card reaches the foot of the screen. Narrowed after it opened, the window wraps the folder onto more
// lines, and the question fits again though the window's height is the same.

/** Long, and still short of Windows' 260-character limit on a path. */
const deep = ["a-folder-whose-name-runs-on-and-on-0123456789", "another-folder-whose-name-runs-on-and-on-0123456789"];

/** The question is capped in the column, and the card reaches the screen's foot. */
async function cappedToFoot(question: Locator) {
  const fit = await question.evaluate((card) => {
    const screen = card.closest<HTMLElement>(".new-session")!;
    const foot = screen.getBoundingClientRect().top + screen.clientHeight - parseFloat(getComputedStyle(screen).paddingBottom);
    const path = card.querySelector<HTMLElement>(".trust-question-path")!;
    return { tight: screen.dataset.tight !== undefined, folderScrolls: path.scrollHeight > path.clientHeight, bottom: card.getBoundingClientRect().bottom, foot };
  });
  expect(fit.tight, "the question takes its place in the column").toBe(true);
  expect(fit.folderScrolls, "the folder gives up lines").toBe(true);
  expect(Math.abs(fit.bottom - fit.foot), "the card reaches the foot of the screen").toBeLessThanOrEqual(0.5);
}

test("the trust question about a long folder fits the smallest window", async ({ ersa }) => {
  const { page } = ersa;
  await page.setViewportSize({ width: 640, height: 400 });
  const { stranger, question, box } = await askAbout(ersa, ...deep);
  await showsWhole(page, question, stranger, box);
  await cappedToFoot(question);
  await ersa.shot("trust-question-long-folder-640x400");
});

test("the trust question about a long folder fits again when the window is narrowed", async ({ ersa }) => {
  const { page } = ersa;
  // Over the room above the box, then narrower only, so the screen's height stays the same.
  await page.setViewportSize({ width: 1100, height: 540 });
  const { stranger, question, box } = await askAbout(ersa, ...deep);
  await showsWhole(page, question, stranger, box);
  // Narrowed a step at a time, so some steps wrap the folder while nothing else on the screen changes height.
  for (let width = 1080; width >= 640; width -= 20) {
    await page.setViewportSize({ width, height: 540 });
    await expect(async () => {
      await showsWhole(page, question, stranger, box);
      // With the window's height to spare, the folder shows whole rather than scrolling under a stale cap.
      const folder = await question.locator(".trust-question-path").evaluate((path) => ({ shown: path.clientHeight, whole: path.scrollHeight }));
      expect(folder.shown, `the folder shows whole at ${width}x540`).toBeGreaterThanOrEqual(folder.whole);
    }).toPass({ timeout: 2_000 });
  }
});

// #376: why a folder could not be added stays only until the user chooses another project from the chip.
test("a failed add's reason leaves once another project is chosen", async ({ ersa }) => {
  const { page } = ersa;
  const first = path.join(ersa.dir, "first");
  const second = path.join(ersa.dir, "second");
  mkdirSync(first);
  mkdirSync(second);
  const screen = page.getByRole("region", { name: "New session" });
  const chip = screen.getByRole("button", { name: /^Project:/ });
  const words = screen.getByRole("textbox", { name: "Message" });
  const question = screen.getByRole("region", { name: /^Trust / });
  for (const folder of [first, second]) {
    const answered = ersa.answerDialog(folder);
    await words.press("Control+o");
    await answered;
    await question.getByRole("button", { name: "Trust" }).click();
    await expect(chip).toHaveAccessibleName(`Project: ${path.basename(folder)}`);
  }

  // A folder that is gone by the time Core reads it: Core refuses it, before or after the trust question.
  const answered = ersa.answerDialog(path.join(ersa.dir, "gone"));
  await words.press("Control+o");
  await answered;
  const problem = screen.getByRole("alert");
  await expect(question.or(problem)).toBeVisible();
  if (await question.isVisible()) await question.getByRole("button", { name: "Trust" }).click();
  await expect(problem).toBeVisible();
  await ersa.shot("add-failed");

  await chip.click();
  await screen.getByRole("option", { name: /first/ }).click();
  await expect(chip).toHaveAccessibleName("Project: first");
  await expect(problem).toHaveCount(0);
  await ersa.shot("another-project-chosen");
});
