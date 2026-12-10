import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

// What arrives in the transcript in the running window (DESIGN.md, Motion: a sent message, streaming prose): while the
// person watches, a sent message fades in over motion-slow and each piece of the agent's streamed words over
// motion-stream, both with motion-ease-out, and the composer takes input while they fade; a session chosen again shows
// its history at once, with nothing fading; and with reduced motion on, nothing fades.

const rail = (page: Page) => page.getByRole("navigation", { name: "Rail" });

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
}

/** Starts a session with a turn the stand-in plays to its end: a recorded short answer. */
async function newSession(page: Page, text: string, count: number) {
  await rail(page).getByRole("button", { name: /^New session in / }).click();
  // Its own composer, not the one of the session shown before it, which has the same name.
  const words = page.getByRole("region", { name: "New session" }).getByRole("textbox", { name: "Message" });
  await expect(words).toBeVisible();
  await words.fill(text);
  await words.press("Enter");
  await expect(rail(page).locator("[data-session-id]")).toHaveCount(count, { timeout: 60_000 });
}

/** The animation each element matching `selector` is given, as its computed style says, with the tokens it should name. */
const animationOf = (page: Page, selector: string, duration: string) =>
  page.evaluate(
    ([selector, duration]) => {
      const ms = (time: string) => (time.trim().endsWith("ms") ? parseFloat(time) : parseFloat(time) * 1000);
      const root = getComputedStyle(document.documentElement);
      const el = document.querySelector(selector);
      const style = el ? getComputedStyle(el) : undefined;
      return {
        name: style?.animationName,
        duration: style ? ms(style.animationDuration) : undefined,
        easing: style?.animationTimingFunction,
        token: { duration: ms(root.getPropertyValue(duration)), easing: root.getPropertyValue("--motion-ease-out").trim() },
      };
    },
    [selector, duration] as const,
  );

/**
 * What is still running in the transcript's page (a loop has no end and is left out), as its name and the class of
 * what it moves, such as `motion-fade .agent-text-arrived`.
 */
const runningInTranscript = (page: Page) =>
  page.evaluate(() =>
    [...(document.querySelector(".transcript-page")?.getAnimations({ subtree: true }) ?? [])]
      .filter((going) => going.playState === "running" && going.effect?.getTiming().iterations !== Infinity)
      .map((going) => {
        const name = "animationName" in going ? String(going.animationName) : String((going as CSSTransition).transitionProperty);
        const target = (going.effect as KeyframeEffect | null)?.target;
        return `${name} .${target?.classList[0] ?? ""}`;
      }),
  );

test("what arrives live fades in, the composer takes input meanwhile, and a session chosen again shows at once", async ({ ersa }) => {
  test.setTimeout(240_000);
  const { page } = ersa;
  await addProject(ersa, "arrivals");
  await newSession(page, "play short", 1);
  const transcript = page.getByRole("region", { name: "Transcript" });
  const words = page.getByRole("textbox", { name: "Message" });
  await expect(page.getByRole("form", { name: "Composer" }).getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 60_000 });

  // The stand-in plays the essay turn of a real recording as it arrived: its words stream in.
  await words.fill("play live");
  await words.press("Enter");

  // The sent message's bubble fades in, alpha only, over motion-slow with motion-ease-out.
  const sent = transcript.locator(".transcript-user[data-arrived]").filter({ hasText: "play live" });
  await expect(sent).toHaveCount(1, { timeout: 30_000 });
  const bubble = await animationOf(page, ".transcript-user[data-arrived]", "--motion-slow");
  expect(bubble).toEqual({ name: "motion-fade", duration: bubble.token.duration, easing: bubble.token.easing, token: bubble.token });
  expect(bubble.token.duration).toBeGreaterThan(0);

  // Each streamed piece fades over motion-stream with motion-ease-out, and one is fading while the words stream.
  await expect(transcript.locator(".agent-text-arrived").first()).toBeAttached({ timeout: 60_000 });
  const piece = await animationOf(page, ".agent-text-arrived", "--motion-stream");
  expect(piece).toEqual({ name: "motion-fade", duration: piece.token.duration, easing: piece.token.easing, token: piece.token });
  expect(piece.token.duration).toBeGreaterThan(0);
  await expect.poll(() => runningInTranscript(page), { timeout: 30_000 }).toContain("motion-fade .agent-text-arrived");

  // The composer takes what is typed while the words fade in.
  await words.fill("typed while it streams");
  await expect(words).toHaveValue("typed while it streams");
  await expect.poll(() => runningInTranscript(page), { timeout: 30_000 }).toContain("motion-fade .agent-text-arrived");
  await ersa.shot("streaming");
  await words.fill("");

  // The composer's focal glow fades in over motion-settle with motion-ease-out, as a change of its own shadow.
  const glow = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector(".composer-box") as Element);
    const root = getComputedStyle(document.documentElement);
    const properties = style.transitionProperty.split(",").map((p) => p.trim());
    const at = properties.indexOf("box-shadow");
    const durations = style.transitionDuration.split(",").map((d) => d.trim());
    const easings = style.transitionTimingFunction.split(/,(?![^(]*\))/).map((e) => e.trim());
    return { at, duration: durations[at], easing: easings[at], settle: root.getPropertyValue("--motion-settle").trim(), out: root.getPropertyValue("--motion-ease-out").trim() };
  });
  expect(glow.at).toBeGreaterThanOrEqual(0);
  expect(parseFloat(glow.duration ?? "0") * 1000).toBe(parseFloat(glow.settle));
  expect(glow.easing).toBe(glow.out);

  // The turn ends; another session is started, and this one chosen again: its history shows at once, nothing fading.
  await expect(page.getByRole("form", { name: "Composer" }).getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 120_000 });
  const firstId = await rail(page).locator("[data-session-id]").first().getAttribute("data-session-id");
  await newSession(page, "play short", 2);
  await expect(page.getByRole("form", { name: "Composer" }).getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 60_000 });
  await rail(page).locator(`[data-session-id="${firstId}"] .session`).click();
  await expect(transcript.locator(".transcript-user").filter({ hasText: "play live" })).toBeVisible();
  // Its words, the person's and the agent's, show at once: nothing in a bubble or the agent's text moves. (A tool
  // card's mark has its own enter, which this ticket leaves as it is.)
  const text = await page.evaluate(() =>
    [...document.querySelectorAll(".transcript-page .transcript-user, .transcript-page .agent-text")]
      .flatMap((el) => el.getAnimations({ subtree: true }))
      .filter((going) => going.playState === "running")
      .map((going) => ("animationName" in going ? String(going.animationName) : "transition")),
  );
  expect(text).toEqual([]);
  await expect(transcript.locator("[data-arrived], .agent-text-arrived")).toHaveCount(0);
  await ersa.shot("chosen-again");
});

// verifies: ARCH-CORE-R27
test("with reduced motion on, what arrives live appears at once", async ({ ersa }) => {
  test.setTimeout(240_000);
  const { page } = ersa;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addProject(ersa, "arrivals-still");
  await newSession(page, "play short", 1);
  const transcript = page.getByRole("region", { name: "Transcript" });
  const words = page.getByRole("textbox", { name: "Message" });
  await expect(page.getByRole("form", { name: "Composer" }).getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 60_000 });
  await words.fill("play live");
  await words.press("Enter");
  await expect(transcript.locator(".transcript-user[data-arrived]")).toHaveCount(1, { timeout: 30_000 });
  await expect(transcript.locator(".agent-text-arrived").first()).toBeAttached({ timeout: 60_000 });
  // Read while the words stream: each fade has ended as it began.
  for (let i = 0; i < 5; i++) {
    expect(await runningInTranscript(page)).toEqual([]);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  await ersa.shot("streaming-still");
});
