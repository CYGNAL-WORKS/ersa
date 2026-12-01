import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./harness";

// The sign-in note against the real Core with the stand-in reporting signed out (FLOW-SIGN-IN). The Claude Code
// adapter starts its sign-in on the stand-in, which refuses it in words of its own, so Core refuses with the backend's
// reason, which the note shows: a sign-in is never played here, and nothing is opened.
test.use({ signedOut: true });

test("a signed-out backend shows the sign-in note, and a start Core refuses says why", async ({ ersa }) => {
  const { page } = ersa;
  const screen = page.getByRole("region", { name: "New session" });
  await expect(page.locator(".sign-in-words")).toHaveText("Claude Code isn't signed in on this host. Sign in to start a session.");
  // The composer is unavailable while the note shows (FLOW-SIGN-IN-R01).
  await expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  await ersa.shot("signed-out");
  await screen.getByRole("button", { name: "Sign in" }).click();
  // Core refuses: the note says it couldn't be started, with the backend's reason, and offers Sign in again (R03).
  // announced as an alert, the same words shown in the note.
  await expect(screen.getByRole("alert")).toHaveText("Claude Code's sign-in couldn't be started. This stand-in doesn't sign in.");
  await expect(page.locator(".sign-in-words")).toHaveText("Claude Code's sign-in couldn't be started. This stand-in doesn't sign in.");
  await expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  await ersa.shot("refused");
});

// The sign-in note with the trust question open (#738): Sign in is refused and the note grows by the reason, then the
// backend is signed in elsewhere and the window comes back, so the screen reads the backends again and the note fades
// out, the question staying open beneath it. Neither the question's fit nor the note's room may set off a
// ResizeObserver loop, which Chromium reports as an error on the window. Each step is shot in light and dark.
test("with the trust question open, the note grows and fades out, and no ResizeObserver loop is reported", async ({ ersa }) => {
  const { page } = ersa;
  const screen = page.getByRole("region", { name: "New session" });
  const question = screen.getByRole("region", { name: /^Trust / });
  const reported: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") reported.push(m.text());
  });
  page.on("pageerror", (e) => reported.push(String(e)));
  // What the window itself hears, and each time it saw the note leaving.
  await page.evaluate(() => {
    const seen: { errors: string[]; leaving: number } = { errors: [], leaving: 0 };
    (window as unknown as { seen: typeof seen }).seen = seen;
    window.addEventListener("error", (e) => seen.errors.push(e.message));
    new MutationObserver(() => {
      if (document.querySelector(".composer-note[data-leaving]")) seen.leaving += 1;
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  // The question's folder is under the test's temporary folder, whose path names the Windows user: it is painted over.
  const folder = [page.locator(".trust-question-path")];
  const both = async (name: string) => {
    await ersa.shot(`${name}-light`, folder);
    await page.emulateMedia({ colorScheme: "dark" });
    await ersa.shot(`${name}-dark`, folder);
    await page.emulateMedia({ colorScheme: "light" });
  };

  await expect(page.locator(".sign-in-note")).toBeVisible();
  const stranger = path.join(ersa.dir, "stranger");
  mkdirSync(stranger);
  const answered = ersa.answerDialog(stranger);
  await screen.getByRole("button", { name: /^Project:/ }).click();
  await screen.getByRole("option", { name: /Add project…/ }).click();
  await answered;
  await expect(question).toHaveAccessibleName("Trust stranger?");
  await both("note-and-question");

  // Refused: the note grows by the reason, and the question stays whole beneath it, above the box.
  await screen.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".sign-in-words")).toHaveText("Claude Code's sign-in couldn't be started. This stand-in doesn't sign in.");
  const fits = () =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) =>
          requestAnimationFrame(() => {
            const card = document.querySelector(".trust-question")!.getBoundingClientRect();
            const box = document.querySelector(".composer-box")!.getBoundingClientRect();
            resolve(card.bottom <= box.top && card.height > 0);
          }),
        ),
    );
  await expect.poll(fits).toBe(true);
  await both("refused-with-question");

  // Signed in elsewhere; the window comes back and reads the backends: the note fades out, the question stays.
  ersa.signInElsewhere();
  // The close message is sent again until the window is hidden: one sent can go unheeded (two of four tries once).
  await expect
    .poll(
      async () => {
        await ersa.closeWindow();
        return ersa.windowShown();
      },
      { timeout: 10_000 },
    )
    .toBe(false);
  await ersa.openWindow();
  // Shot as it fades, when the shot is quick enough to catch it; the count below is what the check reads.
  await page.locator(".composer-note[data-leaving]").waitFor({ timeout: 15_000 }).then(
    () => ersa.shot("note-fading", folder),
    () => {},
  );
  await expect(page.locator(".sign-in-note")).toHaveCount(0, { timeout: 15_000 });
  expect(await page.evaluate(() => (window as unknown as { seen: { leaving: number } }).seen.leaving)).toBeGreaterThan(0);
  await expect(question).toHaveAccessibleName("Trust stranger?");
  await expect.poll(fits).toBe(true);
  await both("note-gone-question-open");

  const heard = await page.evaluate(() => (window as unknown as { seen: { errors: string[] } }).seen.errors);
  expect([...heard, ...reported].filter((m) => m.includes("ResizeObserver"))).toEqual([]);
});
