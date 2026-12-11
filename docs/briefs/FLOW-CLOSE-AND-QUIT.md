---
id: FLOW-CLOSE-AND-QUIT
type: flow
title: Close the window, quit Ersa
status: ready
references: [LAY-SHELL, PROTO-CORE-API, FLOW-RESUME-SESSION]
adrs: [0011, 0035]
---

# Close the window, quit Ersa

## Intent

Closing the window and quitting are different acts. Closing hides the window to the tray icon: Core and every session keep running, so an agent can finish its work with the window out of the way. Quit, from the tray icon's menu or the title bar's File menu (CMP-TITLE-BAR-R05), stops Ersa entirely: Core stops every session and exits, and nothing of Ersa is left running. A Shell that exits any other way (a crash, an update, a kill) leaves Core and the sessions running, and the next launch attaches to them.

## Requirements

- **FLOW-CLOSE-AND-QUIT-R01**: When the user closes the window, Ersa shall hide it, keep the tray icon, and leave Core and every session running.
- **FLOW-CLOSE-AND-QUIT-R02**: When the user opens Ersa from the tray icon, or launches Ersa while it is already running, Ersa shall show the existing window, attached to the same Core, and shall not start a second Shell.
- **FLOW-CLOSE-AND-QUIT-R03**: When the user chooses Quit from the tray icon's menu, Ersa shall ask Core to shut down (`core.shutdown`) and exit only after Core has stopped.
- **FLOW-CLOSE-AND-QUIT-R04**: When the user chooses Quit while any session is working or waiting on the user (a tile state of starting, running or waiting on the user; an idle session is not counted), Ersa shall first ask the user to confirm, saying how many sessions will stop; when the user cancels, Ersa shall leave the window, Core and every session as they were.
- **FLOW-CLOSE-AND-QUIT-R05**: When Core shuts down for a quit, every session that was running shall end with reason `user_stopped`, and no backend process it started shall remain.
- **FLOW-CLOSE-AND-QUIT-R06**: When Core has not stopped within 10 seconds of a quit, Ersa shall end Core's process tree and exit.
- **FLOW-CLOSE-AND-QUIT-R07**: When the Shell exits without a quit, Core and every session shall keep running, and the next launch shall attach to that Core.
- **FLOW-CLOSE-AND-QUIT-R08**: A release build shall serve its Core on the endpoint label `daily` with its data in the `daily` folder of Ersa's application data folder, launch that Core itself and shut it down on quit; a debug build shall refuse to attach to the label `daily`.
- **FLOW-CLOSE-AND-QUIT-R09**: A release build shall keep its window's web data (the webview's own data folder) inside the `daily` folder, so that the daily build and a development build share no web data.
- **FLOW-CLOSE-AND-QUIT-R10**: A release build shall hold a one-window claim of its own, apart from a debug build's, so that one daily window and one development window can run at once, each the only window of its build.
- **FLOW-CLOSE-AND-QUIT-R11**: When Ersa's application data folder can't be found, a release build shall start no Core and attach to none, and shall open its window to say why.
- **FLOW-CLOSE-AND-QUIT-R12**: When Ersa's application data folder can't be found, a release build shall keep its window's web data in a folder of its own in the system's temporary folder, never in the webview's default folder, which a debug build uses.

## Development

A debug build attached to a labeled endpoint (LAY-SHELL, Development) quits without shutting that Core down: it was started by someone else, such as a replay or a test. The daily build (ADR 0035) is a Shell of its own: one daily window and one development window may run at once, each the only one of its build, each with its own Core; quitting the daily build shuts down its Core. The installer puts the daily build where Windows' per-user installer puts it, Ersa's folder in the user's local application data, beside the development build's data; its uninstall removes only what it installed, so both builds' data stay.

## Open questions

- R06 beyond Windows: on Linux, ending Core's process group leaves each backend's own process group running, so a backend's tree outlives a Core ended that way (on Windows, job objects end the backends with Core); on macOS the Shell cannot yet find the process behind Core's socket, so Quit asks Core to stop but cannot end it. Windows first (ADR 0006); the other platforms need a rule before they are built.
- Whether the first close tells the user once that Ersa is still running in the tray.
- The macOS equivalent: menu bar icon, and whether the Dock icon stays.
- Whether Ersa starts at login, hidden in the tray.

## Changes

- 2026-12-10: from the #79 to #82 and #159 inbox: the open question on how the quit question words a quit that failed is closed. As #159 builds it, the question says "Ersa didn't quit." and then the reason, and the Shell's quit command gives no reason of its own, so nothing it shows names Core; the words are the string catalog's (`CONTENT.md`). No requirement IDs changed.
- 2026-12-10: for #547: the title bar's File menu offers Close window and Quit, which do what closing the window (R01) and the tray icon's Quit (R03, R04) do (CMP-TITLE-BAR-R05). The File menu's item is named Quit, as the tray's is, where Claude Desktop names both Exit. No requirement IDs changed.
- 2026-11-13: from #349 inbox: when Ersa's application data folder can't be found there is no `daily` folder, so the daily build runs no Core and its window says why; that window's web data goes in a folder of its own in the system's temporary folder. The window is the only place the user learns what went wrong, and Ersa keeps nothing in web data. FLOW-CLOSE-AND-QUIT-R11 and R12 added.
- 2026-11-13: from #342 inbox: the daily build installs in the per-user installer's default folder, beside the development build's data, which it never removes; its window's web data goes inside the `daily` folder, since both builds share one bundle identifier and so would share the webview's data. FLOW-CLOSE-AND-QUIT-R09 added; R10 gives ADR 0035's separate window claim its own requirement. Whether the uninstaller leaves the development data is the install ticket's owner check.
- 2026-11-13: the daily build runs beside a development build, each with its own Shell and Core (ADR 0035). FLOW-CLOSE-AND-QUIT-R08 added.
- 2026-11-05: from #155 inbox: the wording of a failed quit's reason is an open question. No requirement IDs changed.
- 2026-11-02: US spelling (ADR 0020, docs/design/CONTENT.md). Meaning unchanged; no requirement IDs changed.
- 2026-11-02: from #32 inbox: R04 says which sessions count (starting, running, waiting on the user; meaning unchanged); the limits of R06 on Linux and macOS recorded as an open question.
- 2026-11-01: created ready, from the owner's decision that the window closes to the tray and Quit stops Core.
