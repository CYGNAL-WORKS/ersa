---
id: FLOW-READ-RAW-LOG
type: flow
title: Read a session's raw log in the developer pane
status: ready
references: [LAY-SHELL, PROTO-CORE-API]
adrs: [0042]
---

# Read a session's raw log in the developer pane

## Outcome

Someone working on Ersa, or finding out why a session misbehaved, sees exactly what Ersa and the session's backend said to each other, as it happens, without leaving the window or stopping the session. Nobody else ever needs the pane: it is closed until asked for, and nothing a person does in Ersa depends on it.

Claude Desktop has no such pane, so nothing here follows it. The pane reads as the network list of a browser's developer tools does, which the people who open it already know.

## Trigger

The user chooses Developer pane in the title bar's View menu (`LAY-SHELL`, The workbench).

## Steps

1. The workbench opens at the right of the window with the developer pane in it, and the menu item is marked. Choosing the item again, or the pane's Close, closes the workbench, and keyboard focus that was inside it goes to the Menu button. Ersa remembers whether it was open, and how wide, the next time it starts.
2. The pane lists the active session's raw log, oldest line first: when the line crossed, which way it went (from the backend, or to it), and the line's start, one line to a row.
3. While the session runs, new lines join the end and the list follows them. Once the user scrolls away from the end, the list stays where they are reading and offers Jump to latest, which says how many lines have arrived since, once any has.
4. The user selects a row. Beneath the list the pane shows that line whole, laid out with indentation when it is JSON, with Copy, which copies the line as it crossed. The line stays selected, and its detail open, until the user closes it or selects another.
5. The user types in the filter field. The list shows only the lines that contain the text, whatever its case, and says how many of the lines those are.
6. The user chooses Open diagnostic log. The diagnostic log's file opens in the app the system uses for it.
7. The user makes another session active. The pane shows that session's raw log, with no line selected; the filter stays.

## Variations and errors

- **No active session** (the new-session screen): the pane says to choose a session.
- **Nothing held**: a session Ersa is not running, or one that ran while nobody had it open, has no lines. The pane says they appear while the session runs.
- **The backend starts again** (a resume, or a start after a failure): the earlier lines stay and the new ones follow them (PROTO-CORE-API-R136, R137).
- **Earlier lines are gone.** Core holds a bounded amount of each session's raw log, and the pane holds the newest 50,000 lines. When lines before the first one listed are no longer held, the list's first row says so.
- **A very long line**, such as an attached image: the row shows its start; the detail shows the start Core sent, says how large the whole line is, and Copy copies what is shown.
- **The selected line leaves the list**, left out by the filter or no longer held: its detail stays open and no row is highlighted, until the list shows the line again. Up and Down then go to the listed line nearest it. When the pane starts its reading over, as on connecting to Core again, the selection goes with the lines.
- **The raw log can't be read**, as when Ersa can't reach Core: the pane says so with the reason, keeps the lines it has, and keeps trying; when a read succeeds the message goes.
- **Ersa connects to Core again.** A Core that restarted holds none of the lines it had and numbers them from the start again, so the pane lets go of the lines it holds and reads the session's raw log from the first line held. Against the same Core that reads the same lines again.
- **The diagnostic log can't be opened**: the pane says so with the reason, on a line of its own beneath the one that says the raw log can't be read when both stand, so neither hides the other. It says so until the user next presses or types anywhere in the pane, makes another session active or closes the workbench: nothing tries the open again, so nothing else would end it. In a debug build attached to a labeled endpoint (`LAY-SHELL`, Development) Ersa has no diagnostic log of its own, and the button is unavailable and says why.
- **The open state can't be kept**, as against a replay, which keeps no settings: the workbench opens and closes all the same, and nothing is said.
- **The sessions page or the Resume list is showing**: the workbench stays, showing the active session's raw log.
- **The settings page is showing**: the workbench stays, showing the active session's raw log, behind the page (`LAY-SHELL`, The settings page).

## Requirements

- ~~**FLOW-READ-RAW-LOG-R01**~~: retired 2026-12-10 (Developer pane moves from the arrange menu to the title bar's View menu, and focus goes to the Menu button), replaced by R27.
- **FLOW-READ-RAW-LOG-R02**: Ersa shall keep whether the workbench is open, and its width, across restarts, starting with it closed when neither has been kept; when it can't keep them it shall leave the workbench as the user set it and say nothing.
- **FLOW-READ-RAW-LOG-R03**: While the developer pane is open, Ersa shall list the active session's raw log oldest first, each line as one row with the time it crossed in the user's local time to the millisecond, its direction, and the start of its text, and shall give each row's direction in words to assistive technology.
- **FLOW-READ-RAW-LOG-R04**: When the active session changes while the pane is open, Ersa shall list the new active session's raw log from the first line Core holds, with no line selected, and shall show no line of the session it left.
- ~~**FLOW-READ-RAW-LOG-R05**~~: retired 2026-11-24, see FLOW-READ-RAW-LOG-R19.
- **FLOW-READ-RAW-LOG-R06**: While the workbench is closed, Ersa shall not ask for any session's raw log.
- **FLOW-READ-RAW-LOG-R07**: While the list shows its end, Ersa shall keep it at the end as lines arrive; once the user has scrolled away from the end, Ersa shall leave the rows in view where they are, say how many lines have arrived since, once any has, and offer Jump to latest, which returns to the end and to following.
- **FLOW-READ-RAW-LOG-R08**: Ersa shall keep in the page only the rows in or near view, however many lines the pane holds.
- **FLOW-READ-RAW-LOG-R09**: The pane shall hold at most the newest 50,000 lines of a session, and when an answer starts later than the line asked for, shall let go of the lines it holds and list from that answer's first line. Whenever lines before the first it lists are no longer held, by the pane or by Core, the list's first row shall say that earlier lines are no longer held.
- **FLOW-READ-RAW-LOG-R10**: When the user selects a row, Ersa shall show that line beneath the list as it crossed, indented as JSON when the whole line is valid JSON and unchanged otherwise, with Copy, which shall put the line as it crossed on the clipboard and say it is copied only once it is there. Closing the detail from inside it shall move keyboard focus to the list.
- **FLOW-READ-RAW-LOG-R11**: Ersa shall ask for every raw log line with `clip` 262144 (PROTO-CORE-API-R138), and for a line that came back cut shall say in its detail how large the whole line is and that its start is shown, shall show the start unchanged, and shall copy what is shown.
- **FLOW-READ-RAW-LOG-R12**: While the filter field holds text, Ersa shall list only the lines whose text contains it, compared without regard to case, shall say how many of the lines held are listed, and shall go on following as R07 says; emptying the field shall list every line again.
- **FLOW-READ-RAW-LOG-R13**: When the user chooses Open diagnostic log, Ersa shall open the diagnostic log's file with the system's app for it, and shall say so with the reason when it could not be opened; in a debug build attached to a labeled endpoint, the button shall be unavailable and give that reason.
- **FLOW-READ-RAW-LOG-R14**: With no active session the pane shall say to choose a session; with an active session whose raw log holds no line it shall say that lines appear while the session runs; until the first answer for a session arrives it shall say it is reading; and with a filter that no line contains it shall say so.
- **FLOW-READ-RAW-LOG-R15**: When a read of the raw log fails, the pane shall say so with the reason, keep the lines it holds, and go on asking as R19 says; when a later read succeeds the message shall go.
- **FLOW-READ-RAW-LOG-R16**: The user shall be able to resize the workbench by dragging its edge beside the transcript, and from the keyboard with the arrow keys while that edge has focus; its width shall never be more than half the width it shares with the transcript area, and never less than its least width while that half allows it.
- **FLOW-READ-RAW-LOG-R17**: The list shall take keyboard focus as one stop; with focus in it, Up and Down shall move the selection by a row, Home and End to the first and last row, and Escape shall clear the selection and close the detail, leaving focus in the list.
- **FLOW-READ-RAW-LOG-R18**: When Ersa connects to Core again while the pane is open, the pane shall let go of the lines it holds and read the active session's raw log from the first line Core holds.
- **FLOW-READ-RAW-LOG-R19**: While the pane is open with an active session, Ersa shall read that session's raw log from the line after the last it holds: at once when the pane opens, the active session changes or Ersa connects to Core again; again at once after a read that added a line to those the pane holds; and after any other read, a second after it asked for that read, or when that read ends if that is later.
- **FLOW-READ-RAW-LOG-R20**: When the user chooses Jump to latest while keyboard focus is on it, Ersa shall move keyboard focus to the list.
- **FLOW-READ-RAW-LOG-R21**: A selected line shall stay selected, with its detail open, as lines arrive, as the list scrolls, while the filter leaves the line out and after the pane lets go of the line (R09), and the list shall show its row as selected whenever it lists the line. Only the user closing the detail, clearing the selection or selecting another line, a change of active session (R04) and the pane starting its reading over (R22) shall end the selection.
- **FLOW-READ-RAW-LOG-R22**: Whenever the pane lets go of every line it holds and reads the session's raw log again from the first line Core holds, as on connecting to Core again (R18) and on opening again while it was closing, it shall clear the selection and close the detail.
- **FLOW-READ-RAW-LOG-R23**: With keyboard focus in the list and no line selected, Down shall select the first line whose row is wholly in view, and Up the last.
- **FLOW-READ-RAW-LOG-R24**: With keyboard focus in the list and a selected line the list does not show, Down shall select the nearest line listed after it and Up the nearest listed before it; where no line is listed that way, each shall select the nearest listed line.
- **FLOW-READ-RAW-LOG-R25**: While the pane says that the diagnostic log could not be opened (R13) and a read of the raw log is failing (R15), it shall say both, neither in place of the other.
- **FLOW-READ-RAW-LOG-R26**: The pane shall go on saying that the diagnostic log could not be opened until the user's next press or key in the pane's toolbar, list or detail, a change of active session, or the user closing the workbench, whichever comes first.
- **FLOW-READ-RAW-LOG-R27**: When the user chooses Developer pane in the title bar's View menu while the workbench is closed, Ersa shall open the workbench with the developer pane; when they choose it while the workbench is open, or choose the pane's Close, Ersa shall close the workbench, moving keyboard focus to the Menu button when it was inside the workbench. The menu item shall be marked while the workbench is open.

## Out of scope

- Showing the diagnostic log or the app log inside the pane. The owner chose a button that opens the file (2026-11-22).
- Projected events, `backend.passthrough` among them: the pane shows lines, not events.
- Editing, replaying or sending lines, and saving the raw log to a file.
- A window of its own for the pane (owner, 2026-11-22).
- The other panes (Files, Diff, Terminal, Browser), and tabs or splits between panes: milestone M2.

## Open questions

- A keyboard shortcut that opens and closes the workbench, which waits on `LAY-SHELL`'s keyboard model.
- Hiding lines by kind, such as a streaming reply's partial messages, which flood the list while the agent writes. The filter shows the lines that contain a text; it can't hide those that do.
- Whether a problem line should push the list down in place of lying over it. It covers the list's first row, the one that says earlier lines are no longer held included, for as long as it stands, and Down with no line selected (R23) counts a covered row as in view.
