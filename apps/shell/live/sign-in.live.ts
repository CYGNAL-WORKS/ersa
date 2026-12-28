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
  // The composer is unavailable while the note shows (FLOW-SIGN-IN-R21).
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
  await ersa.closeWindow();
  await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(false);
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

// Choosing a signed-out backend beside an available one (#1116; FLOW-SIGN-IN-R21 to R23, FLOW-NEW-SESSION-R61):
// Antigravity is available and Claude Code is signed out.
test.describe("choosing a signed-out backend beside an available one", () => {
  test.use({ signedOut: true, antigravity: true });

  test("switches to the signed-out backend, shows its sign-in note, switches back, and keeps it once signed in", async ({ ersa }) => {
    const { page } = ersa;
    await page.emulateMedia({ reducedMotion: "reduce" });
    const screen = page.getByRole("region", { name: "New session" });
    const backend = screen.getByRole("button", { name: /^Backend:/ });
    const words = screen.getByRole("textbox", { name: "Message" });

    // Starts on Antigravity (available), with no note and the composer ready.
    await expect(backend).toHaveAccessibleName("Backend: Antigravity", { timeout: 60_000 });
    await expect(page.locator(".sign-in-note")).toHaveCount(0);
    await expect(words).toBeEnabled();

    // Open the backend list: Claude Code reads Signed out and is choosable.
    await backend.click();
    const claudeOption = page.getByRole("option", { name: /Claude Code/ });
    await expect(claudeOption).toContainText("Signed out");
    await expect(claudeOption).not.toHaveAttribute("aria-disabled", "true");
    await claudeOption.click();

    // Claude Code is selected with its icon, its sign-in note shows, and the composer is unavailable.
    await expect(backend).toHaveAccessibleName("Backend: Claude Code");
    await expect(page.locator(".sign-in-words")).toHaveText("Claude Code isn't signed in on this host. Sign in to start a session.");
    await expect(words).toBeDisabled();
    await ersa.shot("chosen-signed-out-beside-available");

    // Switching back to Antigravity hides the note and restores the composer.
    await backend.click();
    await page.getByRole("option", { name: /Antigravity/ }).click();
    await expect(backend).toHaveAccessibleName("Backend: Antigravity");
    await expect(page.locator(".sign-in-note")).toHaveCount(0);
    await expect(words).toBeEnabled();

    // Choose Claude Code again, then sign in elsewhere and return to the window: Claude Code stays selected and ready.
    await backend.click();
    await page.getByRole("option", { name: /Claude Code/ }).click();
    await expect(page.locator(".sign-in-note")).toBeVisible();
    ersa.signInElsewhere();
    await ersa.closeWindow();
    await expect.poll(() => ersa.windowShown(), { timeout: 10_000 }).toBe(false);
    await ersa.openWindow();
    await expect(page.locator(".sign-in-note")).toHaveCount(0, { timeout: 15_000 });
    await expect(backend).toHaveAccessibleName("Backend: Claude Code");
    await expect(words).toBeEnabled();
    await expect(words).toBeFocused();
  });
});
