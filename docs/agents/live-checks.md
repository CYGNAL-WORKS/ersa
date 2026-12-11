# Live checks

A live check is a Playwright test that drives the real Ersa window on Windows. Write one when a ticket's **Done when** asks for a check in the running app, or when you need to see your change work beyond the unit tests and the gallery. Live checks run on your machine, never in CI.

## Run one

From `apps/shell`, on Windows, with the interface's packages installed (`node scripts/install-packages.mjs` from the repository root, which works in a worktree too):

- `pnpm live live/smoke.live.ts` runs one file; `pnpm live` runs them all.

Each run first builds what it drives from this checkout: the Interface (`pnpm build --minify false`, so a CPU profile names functions), then Core, the stand-in backend, and `ersa` with the Interface embedded, into `target/live-check`. The Rust side builds in debug, so a timing check measures a debug Shell and Core; for an optimized one, set `CARGO_PROFILE_DEV_OPT_LEVEL=3 CARGO_PROFILE_DEV_DEBUG=0` for the run.

Each test gets its own Core (`ersa-core serve` on a random endpoint label, with a data folder in a new temporary folder) and its own window attached to that label. Your own Ersa and Core keep running and are never touched. The window is kept out of sight for its whole life: cloaked, beside every monitor, with no taskbar button, and never in the foreground, so a run draws nothing over what the owner is doing. Its tray icon still appears in the notification area. When the test ends, passed or failed, the harness ends both process trees, removes the temporary folder, and fails the test if anything is left. It waits for every process in the trees to end and let go of its files, the window's WebView2 processes and Core's backends included, and `restart()` does the same before it opens the window again: on a busy machine the first window's WebView2 can hold its folder for seconds after it ends, and a second window started then can't create its WebView.

## Checks on the real Claude Code

A check that asks for the real backend runs the owner's own Claude Code and spends his usage, so it keeps his limits: it runs only on his word, in a scratch folder, on the cheapest model, with no sign-in step, and it touches nothing of his own records, his running Ersa or its data.

- His word is `ERSA_OWNER_ALLOWS_REAL_CLAUDE=1`, set by him for one run. It is never in his user environment, and a session never sets it: a hook on an agent's shell commands refuses one that sets it, while one that only names it, as a search does, runs. Without it the harness skips the check before it writes or starts anything, and reports it skipped with a reason that names the variable and this page. Say so in the pull request's **Evidence** and leave the run to him.
- With it, every session runs on Haiku: the harness starts Core with `ANTHROPIC_MODEL=haiku`, and fails the check when a session asked for another model or reported one. A check that picks a model picks Haiku, and a check that runs the CLI itself passes `--model haiku` and runs it in a folder under the test's `dir`.
- When the check ends, the harness removes the records its sessions left in his Claude folder: the record folder of each folder under `dir`, and the registry file of each CLI it ended that names one of them. It lists nothing else there.
- Its screenshots are never published (Put the screenshots in the pull request).

The recorders (`scripts/record-claude*.mjs`) keep the same word. A recorder starts a CLI only when `ERSA_CLAUDE` names a `.mjs` stand-in, or when the owner has set `ERSA_OWNER_ALLOWS_REAL_CLAUDE=1` for that run, signed in or not. Anything else, such as `claude` on the path, or `ERSA_CLAUDE` naming `claude.exe`, a `.js` or a `.cmd`, it refuses before it parses its arguments, installs, writes or starts anything, with a message that names the variable and this page. The recorders' driver takes the variable out of the CLI's environment. The sign-in recorder's `--cli-version` installs a CLI, so it counts as the installed one unless `ERSA_NPM` names a `.mjs` stand-in npm. Leave a recording that needs the word to the owner, as for a check.

## Write one

Put it in `apps/shell/live/<name>.live.ts`, and import `test` and `expect` from `./harness`. The `ersa` fixture gives you:

- `page`: the window, a Playwright `Page`. Find elements by role and name, as the user sees them. To check a fold is collapsed, assert the frame's `inert` and its height: Playwright counts an element at opacity 0, or inside a frame folded to no height, as visible, so `toBeHidden` fails on it.
- `label`: the endpoint label, which the rail's foot shows as "Attached to <label>".
- `dir`: the test's temporary folder. Make the folders and files the test picks or drops here.
- `answerDialog(answer)`: answers the next system dialog the Interface opens, with a path, a list of paths, or `null` for Cancel. Call it before the step that opens the dialog, and await it afterward: it resolves with the command and the options the Interface asked for. A dialog that opens with no answer waiting fails the test.
- `drop(paths, onto?)`: drops files and folders on the window, over the center of the `onto` locator, as a drop from File Explorer arrives (drag-enter, drag-over, then drag-drop).
- `shot(name, hide?)`: saves a numbered screenshot, with the `hide` locators masked. Take one after each step a reviewer should see, with reduced motion on (`page.emulateMedia({ reducedMotion: "reduce" })` at the test's start), so no shot catches a transition halfway. Mask only an element at rest: on one whose height is mid-ease, the mask lands in the wrong place and can publish what it was meant to hide.
- `openWindow()`: opens the window again as a second launch of Ersa does, which shows it the way the tray icon does.
- `installBackend()`: with `test.use({ installedLater: true })`, Core finds no backend until this puts the stand-in where it looks, as installing one while Ersa runs would.
- `closeWindow()`: closes the window as its close button does. `windowShown()` says whether Windows shows it, read from Windows' own window list, since a hidden window's page still reports itself visible; `placement()` reads where Windows has the shown windows of the Shell's process tree. `running()` says whether the Shell and Core both still run.

Core starts the stand-in backend for sessions by default: it starts and takes messages without calling a model, and these messages make it report what the real CLI would. Only `play …` ends its turn; any other message, `first` or one of these, leaves the session working: a session that must go idle starts with `play short`.

- `write <name>`: asks permission to write that file, and writes it once allowed, as `shelf.live.ts` uses.
- `limits`: two usage windows, with reset times counted from now.
- `tool`: one call of the Read tool and its result, so a tool card shows it done.
- `image`: one call of the Read tool on a picture, returning the picture, so a tool card shows the image.
- `peer`: a message from another session, as the CLI delivers one.
- `play …`: one recorded turn of the real CLI, by turns two tool calls with a short answer and a streamed essay of about 400 words, written at once; `play live` streams the essay on its recorded timing, a running turn to watch without the real CLI. `long-session.live.ts` builds a long session from them; a check on many sessions or on a switch between them builds them this way, since Core's replay server serves one session.

Write the check on the stand-in whenever it can show what you need; a message it lacks is added to the stand-in. To see a motion part-way, `live/held.ts` holds an exit or a size ease: `motion-ease-out` covers most of its distance early, so hold it early in its time. A check on the real Claude Code adds `test.use({ backend: "claude" })` to the file and runs only as Checks on the real Claude Code says.

To time a step, read `performance.now()` inside the next frame's `requestAnimationFrame` callback, not the timestamp WebView2 gives the callback: that is when the frame began, which can be before the step's synchronous work ended, so it counts that work as no time.

`smoke.live.ts` is the smallest example, and `native.live.ts` shows a dialog and a drop.

## What is real

Everything from the Interface inward is real: the Interface, the Shell's bridge, Core, and the backend. Two native parts are answered by the test instead, at the Shell's boundary:

- A system dialog: the Interface's call to the Tauri dialog plugin's `open` or `save` command is answered from the test. The Shell and the system's dialog never see it.
- A file drop: the window receives Tauri's drag-and-drop events with the test's paths, exactly as the Shell delivers them. Unlike a real drop, Tauri doesn't add the dropped paths to its asset scope, so a preview that loads a dropped file through `convertFileSrc` won't load.

## What a live check can't reach

Every window the harness starts is attached to a labeled endpoint, and a live check starts no other app. So what Ersa does only in a window that is not attached can't be driven: today that is Open diagnostic log opening the file, which is unavailable in an attached build (FLOW-READ-RAW-LOG-R13), and the quit question, since an attached window quits at once (FLOW-CLOSE-AND-QUIT, Development). Write the live check for what the attached window does show, and check the rest by hand, once per head:

- Check first that nothing serves the default endpoint: with the owner's own Ersa running, a build that is not attached would join its Core and its sessions. When something does, don't run the check; say so in the pull request and leave it to the owner.
- Run the live-check build's `ersa` with no `ERSA_ATTACH` and with `LOCALAPPDATA` set to a new temporary folder, so it starts a Core and a data folder of its own.
- Do the step, then end both processes and remove the folder.
- In the pull request's **Evidence**, say what you did, what the window and the system showed, and that it was by hand. A ticket whose **Done when** asks for a live check of such a step is met this way.

## Put the screenshots in the pull request

The repository is public, and so is every screenshot you publish, for good. The harness records which backend each test ran in `backend.txt` beside its screenshots, and the script publishes screenshots only from checks that ran the stand-in backend. A check that ran the real Claude Code can show the owner's account, folders or conversation, so when any screenshot came from such a check, or from one whose backend isn't recorded, the script publishes nothing and lists them. Delete the folders it names from `apps/shell/live-results`, run it again, and describe what those checks showed in words in the pull request's **Evidence**: what you did, what the window showed, and that it passed. Open each stand-in screenshot first too, since a path in it can show the Windows user name.

Then, from the repository root:

- `node scripts/live-shots.mjs` pushes the screenshots under `apps/shell/live-results` to the ref `refs/live-shots/<your branch>`, on top of the ones published before, and prints one Markdown image per screenshot. The ref is not a branch, so GitHub's branch list doesn't show it; each image link names the commit it was pushed in. Paste them into the pull request's **Evidence**.

Run the live checks whose screenshots you want last, since the script publishes what the latest run left. When a check fails, read `core.log` and `shell.log` beside its screenshots in `apps/shell/live-results`, and the report in `apps/shell/live-report`.
