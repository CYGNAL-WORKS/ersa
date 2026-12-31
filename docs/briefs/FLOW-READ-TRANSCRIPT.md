---
id: FLOW-READ-TRANSCRIPT
type: flow
title: Follow the agent's work
status: ready
references: [LAY-SHELL, PROTO-AGENT-EVENTS, FLOW-SEND-MESSAGE, FLOW-APPROVE-PERMISSION]
adrs: [0034]
---

# Follow the agent's work

## Outcome

The user reads what the agent said and did in a session, as formatted text with each tool call and each file change shown as a card, live while the agent works and the same when the session is opened later.

## Trigger

The user opens a session, or sends a message (`FLOW-SEND-MESSAGE`) and watches the turn.

## Steps

1. On `LAY-SHELL`'s transcript, the agent's words read as a document: Markdown rendered as formatted text, with code blocks the user can copy.
2. Each tool call shows as a tool card: one row with its state, the tool, what it acts on, and how long it took. The user opens a card to see the call's input and output, and closes it again.
3. Consecutive tool calls fold into one tool group, as Claude Desktop folds a run of calls (`claude-desktop/tool-groups-2026-12-15.txt`): one row that sums up what they did, as "Read 3 files, ran 2 commands", and that shows the call running now in its place while one runs. The user opens the group to see each call's card, and closes it again.
4. A call that changes files shows as a diff card: the same row with the lines added and removed, and the change itself shown open from the start, once its tool group, if it is in one, is open.
5. Calls a subagent makes sit inside the card of the call that started the subagent. What a Claude Code subagent says and thinks does not show as the agent's words or thinking (PROTO-CLAUDE-CODE-STREAM-R109); its report shows as the output of that call when the call waits for it.
6. A link in the agent's words opens in the system's default handler: a web address in the browser, an email address in the mail app.

`docs/design/TRANSCRIPT.md` says how each of these looks.

## Variations and errors

- **A call that fails** says so on its card, and its output is the error. A diff card that fails keeps the change it proposed, so the user sees what was not applied.
- **An edit that replaces every occurrence** of its text shows the change once, and the diff says it is made everywhere that text occurs: the call carries the text, not how many places hold it, so the row's counts are of the change shown.
- **A call that never finished**: one with no result when its turn or its session ends, as when the backend exits part way through it, shows as stopped, with no running mark and no clock (R16). Stopped wins over waiting: a call whose turn ended with its permission request still open shows as stopped, and the request itself stays `FLOW-APPROVE-PERMISSION`'s (Open questions there).
- **A call waiting for the user's permission** says so on its card; the request itself is `FLOW-APPROVE-PERMISSION`'s.
- **What a tool group holds**: two or more tool calls in a row, with the thinking between them. Live, thinking after a run's last call shows below the group until the next call joins the run and takes it in. Anything else that shows ends the run: the agent's words, a message, a permission request, a question, a problem or a notice, as Claude Desktop ends a run at the agent's words and at its cards. A lone call shows as its own card, where Claude Desktop shows its row in a group's place. A diff card and a subagent's card join a group as any call does; the subagent's own calls stay inside its card and are not counted (R10).
- **A call waiting for the user's permission inside a group** keeps the group open, as Claude Desktop does, so its card, and a diff card's change, show while the user decides, and the user cannot close it until the wait ends; after it, the group is as the user last left it. A call that shows as stopped is not waiting (R16). A group's failed and stopped calls stay in it: its row counts them.
- **While a call runs**, the group's row shows it, and the group stays as the user left it, where Claude Desktop opens a group while its calls run: the owner asked not to see every past call at all times.
- **Markdown Ersa does not show as itself**: raw HTML shows as its text, and an image shows as its alternative text linked to its address, or as the address itself when it has no alternative text, never loaded (ADR 0034).
- **A line that turns out to open a construct**: a table's header row reads as a line of the paragraph before it until its delimiter row arrives, then moves into the table. That is the table arriving; the text before that row does not change (R05).
- **The clipboard refuses Copy**: Copy stays as it was and does not say it copied.
- **A link with any other scheme** than `http`, `https` or `mailto` shows as text and opens nothing.
- **An email link whose address holds a quote or a space** opens with each one escaped, which an email address's own rules allow and which keeps what it means. Left as they are, either could end the address where the system hands it to the mail app and let the link add an option of its own; a link is text the agent may have taken from anywhere, so the mail app is given an address to write to and nothing else (R17).
- **A session chosen again** shows at once the transcript this window last showed of it, with what came since added in one change once it has arrived: the window keeps what it showed of each session until it is next loaded, and asks Core only for the events after the last one it shows (R18). Only when Core no longer serves the view those events came from, as for a session Core is not running once nobody reads it (`PROTO-AGENT-EVENTS`, Opening a session), does it take the session's events afresh.
- **A session's events taken afresh**, on its first showing since the window was loaded, from a view Core rebuilt, or when Core holds less of the session than the window shows (a shorter history, or a view that has let go of events the window has not shown), show all at once, once the window holds every event Core had when it answered: the transcript does not fill in from its start while the person waits at its end. Until then the window shows what it last showed of the session, else that the transcript is loading, with the stream's own notes (reconnecting, a failed subscribe and Retry) as at any other time (R19). The composer reads as what shows does, so a running session may offer send rather than stop for those moments; a message sent then waits behind the turn, as `FLOW-SEND-MESSAGE-R18` says. One change says when the transcript is drawn, not how: a session this window has just started from the new-session screen shows its first message from the press and the agent's words fading in, as they arrive in any session (`FLOW-NEW-SESSION-R57`, R59).
- **A session opened from its record** shows the same cards with what the record keeps: a call's progress is live only, so a card read from the record shows its duration and no progress, a call still running when the session is opened shows as running with no clock or progress until its result arrives, and a subagent's calls show only live for now (Open questions). It groups calls the live view split: the record keeps no permission requests or questions (`PROTO-AGENT-EVENTS`), so a run a permission request ended live is one tool group there, and a question's own call joins its run as a tool used, where Claude Desktop lifts a question out of the run.
- **What the backend writes into the conversation** shows as Claude Desktop shows it (`claude-desktop/backend-messages-2026-12-15.txt`). A slash command is the person's message in the form they typed it, as "/rename Probe session", and its output is the agent's words (PROTO-CLAUDE-CODE-STREAM-R103, PROTO-CLAUDE-CODE-STREAM-R104); live, `/rename`'s output shows so, while `/compact`'s does not, as the stream carries it apart (PROTO-CLAUDE-CODE-STREAM, Sequencing). The CLI writes a model chosen in the session controls as "/model" with its output, so a session read from its record shows that too, as Claude Desktop reads such an entry; whether Claude Desktop's own model choice writes one is not recorded. An interrupted request shows the note a turn interrupted live shows (PROTO-CLAUDE-CODE-STREAM-R105). A background task that ended shows as a note saying which task and how it ended (R26, PROTO-CLAUDE-CODE-STREAM-R106), as Claude Desktop shows a row for it; like any block that shows, the note ends a tool group's run. Anything else the backend wrote is a `user.message` whose origin is `system`, which shows nothing: no bubble, no block and none of its attachments, so it opens no turn and ends no run (R25). For Claude Code that is a system reminder, the compaction summary, the note ahead of a local command, the notice of a held message from another session (2.1.316 record `27-compact-between-turns`, 2.1.330 record `08-pair-held-message-a`), and a shell command run with `!`, which Claude Desktop shows as a command with its output and no recording yet holds (Open questions).

## Requirements

- **FLOW-READ-TRANSCRIPT-R01**: The transcript shall render the agent's text as Markdown with GitHub's extensions (tables, strikethrough, task lists, autolinks), as formatted text and never as HTML.
- **FLOW-READ-TRANSCRIPT-R02**: Raw HTML in the agent's text shall show as the text it is, and a Markdown image shall show as its alternative text linked to its address, without loading it.
- **FLOW-READ-TRANSCRIPT-R03**: When the user chooses a link in the agent's text whose scheme is `http`, `https` or `mailto`, Ersa shall open it in the system's default handler; a link with any other scheme shall open nothing.
- **FLOW-READ-TRANSCRIPT-R17**: A `mailto` address Ersa opens shall reach the system holding no `"` and no space, each one escaped and none removed.
- **FLOW-READ-TRANSCRIPT-R04**: Each code block shall offer Copy, which puts the block's text on the clipboard exactly, without its fences or language.
- **FLOW-READ-TRANSCRIPT-R05**: While the agent's text streams, a construct not yet closed (a code block, a list, a table) shall render as far as it has arrived, and the text before it shall not change as the rest arrives.
- **FLOW-READ-TRANSCRIPT-R06**: Each tool call shall show as a tool card: one row with its state (running, waiting for the user, done or failed), the tool's name, its target when the event carries one, and, once done, its duration, from `tool.result`'s `duration_ms` when the event carries one, else from its `tool.requested` to its `tool.result` by their events' `ts`, or, while it runs live, its latest progress or else its elapsed time.
- **FLOW-READ-TRANSCRIPT-R07**: A tool card shall be closed at first, and choosing its row shall open and close it; open, it shall show the call's input fields and its output, or its error for a failed call.
- **FLOW-READ-TRANSCRIPT-R08**: A target that is a path inside the session's workspace folder shall show relative to that folder, comparing the paths whatever separators each uses.
- **FLOW-READ-TRANSCRIPT-R09**: A tool call whose event carries `edits` shall show as a diff card, open at first, with one line diff per file, applying that file's edits in order, between its old and new text, and the counts of lines added and removed on its row; a file written whole shall show as all added lines; while the call waits for the user's permission, the diff card shall say so in its state and still show the change.
- **FLOW-READ-TRANSCRIPT-R10**: A tool call with a parent tool call shall show inside its parent's card, not as a block of the turn.
- **FLOW-READ-TRANSCRIPT-R11**: The agent's thinking shall show as one row saying the agent is thinking, or thought, and its summary when the event carries one, shown when the user opens the row.
- **FLOW-READ-TRANSCRIPT-R12**: Each card's row shall be reachable by keyboard and say to assistive technology the tool, its target, its state, and whether it is open.
- **FLOW-READ-TRANSCRIPT-R13**: A file's diff with an edit that carries `every_occurrence` shall say, above its lines, that a change it shows is made everywhere its text occurs in the file.
- **FLOW-READ-TRANSCRIPT-R14**: A Markdown image with no alternative text shall show its address as the link's text.
- **FLOW-READ-TRANSCRIPT-R15**: When the clipboard refuses Copy's write, Copy shall stay as it was and shall not say it copied.
- **FLOW-READ-TRANSCRIPT-R16**: A tool call that has no result when its turn or its session ends shall show as stopped, with no running mark and no clock.
- **FLOW-READ-TRANSCRIPT-R18**: When the user chooses a session this window has shown since it was last loaded, Ersa shall show at once the transcript it last showed of it, with the events that came since added, and shall subscribe from after the last event shown, unless Core answers with another view.
- **FLOW-READ-TRANSCRIPT-R19**: When the window takes a session's events from Core afresh, Ersa shall show the transcript they build in one change, once it holds every event up to the `last_seq` Core answered the subscribe with, and until then shall show what it last showed of the session, or else that the transcript is loading.
- **FLOW-READ-TRANSCRIPT-R20**: Two or more tool calls in a row, with nothing between them but thinking, shall show as one tool group holding their cards and that thinking in order; any other block shall end the run, and a call with a parent tool call shall not be part of one (R10).
- **FLOW-READ-TRANSCRIPT-R21**: When no call in a tool group shows as running or waiting for the user, its row shall sum up its calls as phrases, one for each kind of call, files edited first and the rest in the order each kind first appears: a call with `edits` as files edited, whatever its target, and any other whose target is a `path` as files read, each counting distinct paths; a `command` as commands run; a `search` as searches; an `address` as pages fetched; a `task` as subagents run; any other as tools used; then how many failed and how many stopped, when any did, and, when any of its calls has a result, its duration from its first call's `tool.requested` to the latest of its calls' `tool.result`s by their events' `ts`.
- **FLOW-READ-TRANSCRIPT-R22**: While a call in a tool group shows as running or waiting for the user (R06, R16), the group's row shall show that call as its own card's row does, the one requested last when several do.
- **FLOW-READ-TRANSCRIPT-R23**: A tool group shall be closed at first, choosing its row shall open and close it, and while it holds a call that shows as waiting for the user's permission it shall be open, whatever the user chose; open, it shall show its cards and thinking rows in order beneath its row.
- **FLOW-READ-TRANSCRIPT-R24**: A tool group's row shall be reachable by keyboard and say to assistive technology what it shows and whether it is open.
- **FLOW-READ-TRANSCRIPT-R25**: A `user.message` whose origin is `system` shall show nothing in the transcript, neither a bubble nor its attachments nor any block, so that it opens no turn's gap and ends no tool group's run.
- **FLOW-READ-TRANSCRIPT-R26**: A `task.ended` shall show as a note saying the background task ended and whether it completed, failed or stopped, naming it by the target of the tool call whose `tool_use_id` it carries when the transcript holds that call and the call has one, and otherwise as a background task with no name.

## Out of scope

- Syntax colors in code blocks and diffs.
- Line numbers in a diff: a call carries the text it replaces, not where it sits.
- Copying a whole message, and the actions Claude Desktop offers beneath a turn.
- Showing a file's full diff against its base, which is the workbench's Diff pane (M2).

## Open questions

- Whether a call already running when its session is opened shows its elapsed time, counted from its event's `ts`, which is the host's clock and not this computer's.
- Whether code blocks and diffs take syntax colors, and from which library (ADR 0015), once the owner has lived with them plain.
- Whether the permission card of a call that changes files shows the change itself, as Claude Desktop's prompt does, rather than its input fields beneath the diff card.
- How a shell command the person runs with `!` shows, once a recording holds one: Claude Desktop shows it as a command with its output, and until then R25 hides its record entry.
- Whether a session opened from its record shows a subagent's calls inside its card: the recorded session's record holds none of them (fixture 2.1.316/34-tool-agent) and the record's projection leaves sidechain entries out (PROTO-CLAUDE-CODE-STREAM-R97), so a reopened session's card shows none.
