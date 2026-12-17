# Live checks

A live check is a Playwright test that drives the real Ersa window on Windows. Write one when a ticket's **Done when** asks for a check in the running app, or when you need to see your change work beyond the unit tests and the gallery. Live checks run on your machine, never in CI.

## Run one

From `apps/shell`, with the interface's packages installed (`node scripts/install-packages.mjs` from the repository root): `pnpm live live/smoke.live.ts` runs one file, `pnpm live` runs them all.

Each run first builds the Interface (unminified, so a CPU profile names functions), Core, the stand-in backend and `ersa` from this checkout into `target/live-check`. The Rust side builds in debug; for a timing check on an optimized build, set `CARGO_PROFILE_DEV_OPT_LEVEL=3 CARGO_PROFILE_DEV_DEBUG=0` for the run.

Each test gets its own Core, on a random endpoint label with a data folder in a new temporary folder, and its own window attached to it, kept out of sight and out of the foreground; only its tray icon shows. Your own Ersa is never touched. When the test ends, and before `restart()` opens the window again, the harness ends both process trees and waits for each process to let go of its files, then fails the test if anything is left.

When a check fails, read `core.log` and `shell.log` beside its screenshots in `apps/shell/live-results`, and the report in `apps/shell/live-report`.

## Checks on the real Claude Code

A check or recording on the real backend runs the owner's own Claude Code, so it runs only on his word and within the limits `CLAUDE.md` (Stack) sets. His word is `ERSA_OWNER_ALLOWS_REAL_CLAUDE=1` (each backend has its own: `ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY=1` for Antigravity), which he sets for one run; the command hook refuses a session's command that sets it. Without it the harness skips the check, and the recorders (`scripts/record-claude*.mjs`) refuse to start anything but a `.mjs` stand-in, each with a message naming the variable: leave the run to him and say so in the pull request's **Evidence**.

With it, the harness runs every session on Haiku and fails a check that asked for or reported another model, and it removes the records the check's sessions left in his Claude folder. A check that picks a model picks Haiku; one that runs the CLI itself passes `--model haiku` and runs it in a folder under the test's `dir`.

## Write one

Put it in `apps/shell/live/<name>.live.ts`, importing `test` and `expect` from `./harness`. `smoke.live.ts` is the smallest example; `native.live.ts` shows a dialog and a drop. The `ersa` fixture gives you:

- `page`: the window, a Playwright `Page`. Find elements by role and name, as the user sees them. Playwright counts an element at opacity 0, or in a frame folded to no height, as visible: check a fold is collapsed by its frame's `inert` and height.
- `label`: the endpoint label, which the rail's foot shows as "Attached to <label>".
- `dir`: the test's temporary folder, for every file and folder the test makes.
- `answerDialog(answer)`: answers the next system dialog with a path, a list of paths, or `null` for Cancel. Call it before the step that opens the dialog and await it after; it resolves with the command and options the Interface asked for. A dialog with no answer waiting fails the test.
- `drop(paths, onto?)`: drops files and folders over the center of the `onto` locator, as File Explorer does.
- `shot(name, hide?)`: saves a numbered screenshot with the `hide` locators masked. Take one after each step a reviewer should see, with reduced motion on from the test's start (`page.emulateMedia({ reducedMotion: "reduce" })`), and mask only an element at rest: a mask on one mid-ease lands in the wrong place.
- `openWindow()`: a second launch of Ersa, which shows the window as the tray icon does. `closeWindow()`: the close button.
- `windowShown()`: whether Windows shows the window (a hidden page still reports itself visible); `placement()`: where Windows has the Shell's windows; `running()`: whether Shell and Core both run.
- `installBackend()`: with `test.use({ installedLater: true })`, puts the stand-in backend where Core looks, as installing one while Ersa runs would.

Write the check on the stand-in backend whenever it can show what you need, and add to the stand-in a message it lacks. A stand-in session stays working until `play …` ends its turn, so a session that must go idle starts with `play short`. Its messages:

- `write <name>`: asks permission to write that file, and writes it once allowed.
- `limits`: two usage windows, with reset times counted from now.
- `tool`: one Read call and its result. `image`: one Read call on a picture, returning it.
- `peer`: a message from another session, as the CLI delivers one.
- `play …`: one recorded turn of the real CLI (two tool calls with a short answer, then a streamed essay of about 400 words), written at once; `play live` streams it on its recorded timing. Core's replay server serves one session, so a check on many sessions or a switch between them builds them from `play`, as `long-session.live.ts` does.

A check on the real Claude Code adds `test.use({ backend: "claude" })` to the file.

To see a motion part-way, `live/held.ts` holds an exit or a size ease; `motion-ease-out` covers most of its distance early, so hold it early. To time a step, read `performance.now()` inside the next frame's `requestAnimationFrame` callback: the timestamp WebView2 passes the callback is when the frame began, before the step's work ended.

## What is real

Everything from the Interface inward is real. Two native parts are answered by the test at the Shell's boundary: a system dialog (the Tauri dialog plugin's `open` or `save` call is answered from the test) and a file drop (the window receives Tauri's drag-and-drop events with the test's paths). Tauri does not add test-dropped paths to its asset scope, so a preview that loads a dropped file through `convertFileSrc` won't load.

## What a live check can't reach

Every window the harness starts is attached to a labeled endpoint, so what Ersa does only in an unattached window (today, Open diagnostic log opening the file, FLOW-READ-RAW-LOG-R13, and the quit question, since an attached window quits at once, FLOW-CLOSE-AND-QUIT, Development) is checked by hand, once per head, and the live check covers what the attached window shows:

- When something serves the default endpoint, such as the owner's own Ersa, an unattached build would join its Core: skip the check, say so in the pull request and leave it to the owner.
- Otherwise run the live-check build's `ersa` with no `ERSA_ATTACH` and `LOCALAPPDATA` set to a new temporary folder, do the step, end both processes and remove the folder.
- Say in **Evidence** what you did, what the window and the system showed, and that it was by hand. This meets a **Done when** that asks for a live check of the step.

## Put the screenshots in the pull request

The repository is public, so every screenshot you publish is public for good. From the repository root, `node scripts/live-shots.mjs` pushes the screenshots under `apps/shell/live-results` to the ref `refs/live-shots/<your branch>` (not a branch, so GitHub's branch list doesn't show it) and prints one Markdown image per screenshot for **Evidence**. It publishes what the latest run left, so run the checks whose screenshots you want last.

It publishes only screenshots from checks that ran the stand-in. When it lists others, delete the folders it names, run it again, and describe those checks in words in **Evidence**: what you did, what the window showed, and that it passed. Open each stand-in screenshot before you publish it, since a path in it can show the Windows user name.
