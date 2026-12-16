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
3. A call that changes files shows as a diff card: the same row with the lines added and removed, and the change itself shown open from the start.
4. Calls a subagent makes sit inside the card of the call that started the subagent.
5. A link in the agent's words opens in the system's default handler: a web address in the browser, an email address in the mail app.

`docs/design/TRANSCRIPT.md` says how each of these looks.

## Variations and errors

- **A call that fails** says so on its card, and its output is the error. A diff card that fails keeps the change it proposed, so the user sees what was not applied.
- **An edit that replaces every occurrence** of its text shows the change once, and the diff says it is made everywhere that text occurs: the call carries the text, not how many places hold it, so the row's counts are of the change shown.
- **A call that never finished**: one with no result when its turn or its session ends, as when the backend exits part way through it, shows as stopped, with no running mark and no clock (R16). Stopped wins over waiting: a call whose turn ended with its permission request still open shows as stopped, and the request itself stays `FLOW-APPROVE-PERMISSION`'s (Open questions there).
- **A call waiting for the user's permission** says so on its card; the request itself is `FLOW-APPROVE-PERMISSION`'s.
- **Markdown Ersa does not show as itself**: raw HTML shows as its text, and an image shows as its alternative text linked to its address, or as the address itself when it has no alternative text, never loaded (ADR 0034).
- **A line that turns out to open a construct**: a table's header row reads as a line of the paragraph before it until its delimiter row arrives, then moves into the table. That is the table arriving; the text before that row does not change (R05).
- **The clipboard refuses Copy**: Copy stays as it was and does not say it copied.
- **A link with any other scheme** than `http`, `https` or `mailto` shows as text and opens nothing.
- **An email link whose address holds a quote or a space** opens with each one escaped, which an email address's own rules allow and which keeps what it means. Left as they are, either could end the address where the system hands it to the mail app and let the link add an option of its own; a link is text the agent may have taken from anywhere, so the mail app is given an address to write to and nothing else (R17).
- **A session chosen again** shows at once the transcript this window last showed of it, with what came since added in one change once it has arrived: the window keeps what it showed of each session until it is next loaded, and asks Core only for the events after the last one it shows (R18). Only when Core no longer serves the view those events came from, as for a session Core is not running once nobody reads it (`PROTO-AGENT-EVENTS`, Opening a session), does it take the session's events afresh.
- **A session's events taken afresh**, on its first showing since the window was loaded, from a view Core rebuilt, or when Core holds less of the session than the window shows (a shorter history, or a view that has let go of events the window has not shown), show all at once, once the window holds every event Core had when it answered: the transcript does not fill in from its start while the person waits at its end. Until then the window shows what it last showed of the session, else that the transcript is loading, with the stream's own notes (reconnecting, a failed subscribe and Retry) as at any other time (R19). The composer reads as what shows does, so a running session may offer send rather than stop for those moments; a message sent then waits behind the turn, as `FLOW-SEND-MESSAGE-R18` says. One change says when the transcript is drawn, not how: a session this window has just started from the new-session screen shows its first message from the press and the agent's words fading in, as they arrive in any session (`FLOW-NEW-SESSION-R57`, R59).
- **A session opened from its record** shows the same cards with what the record keeps: a call's progress is live only, so a card read from the record shows its duration and no progress, a call still running when the session is opened shows as running with no clock or progress until its result arrives, and a subagent's calls show only live for now (Open questions).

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

## Built so far

Formatted text (R01 to R05, R14, R15, R17), tool cards and the thinking row (R06 to R08, R10 to R12), diff cards (R09, R13), the stopped state (R16), a session chosen again shown from what the window kept (R18), and a session's events taken afresh shown in one change (R19).

## Out of scope

- Syntax colors in code blocks and diffs.
- Line numbers in a diff: a call carries the text it replaces, not where it sits.
- Copying a whole message, and the actions Claude Desktop offers beneath a turn.
- Showing a file's full diff against its base, which is the workbench's Diff pane (M2).

## Open questions

- Whether a call already running when its session is opened shows its elapsed time, counted from its event's `ts`, which is the host's clock and not this computer's.
- Whether code blocks and diffs take syntax colors, and from which library (ADR 0015), once the owner has lived with them plain.
- Whether consecutive tool cards group into one row, as Claude Desktop groups a run of calls.
- Whether the permission card of a call that changes files shows the change itself, as Claude Desktop's prompt does, rather than its input fields beneath the diff card.
- Whether a session opened from its record shows a subagent's calls inside its card: the recorded session's record holds none of them (fixture 2.1.316/34-tool-agent) and the record's projection leaves sidechain entries out (PROTO-CLAUDE-CODE-STREAM-R97), so a reopened session's card shows none.

## Changes

- 2026-12-15: for the first send (FLOW-NEW-SESSION, Changes): a session just started from the new-session screen shows its first message from the press, before the transcript, and only the agent's words fade in when the transcript shows (FLOW-NEW-SESSION-R57, R59). No requirement here added, retired or reworded.
- 2026-12-10: the owner's direction of 2026-12-10 on the first send (FLOW-NEW-SESSION, Changes): a session the window has just started from the new-session screen shows its first message and the agent's words fading in, which overrides #942's call, resting on R19, that they show with the page and no fade of their own. R19's one change says when the transcript is drawn, not how, so it stands unchanged. FLOW-NEW-SESSION-R56 added there; no requirement here added, retired or reworded.
- 2026-12-09: planning for #928 (#932). Built so far gains R19. Three of #932's calls written in as built, each one the owner can overrule (judgment): events are taken afresh also when Core holds less than the window shows; on the same view, what came since is added in one change rather than one per event, which keeps a rebuilt view's early events off a kept transcript; and while catching up the composer reads as what shows does, so a running session may offer send rather than stop for those moments, which is harmless, since a message sent then waits behind the turn (FLOW-SEND-MESSAGE-R18). No requirement added, retired or reworded.
- 2026-12-08: planning for #927 (#931). Built so far gains R18. The reason the line below gave for keeping every shown session's transcript uncapped was wrong, since the window used to hold only the shown one's; it now gives #927's measurement (#926's review). No requirement added, retired or reworded.
- 2026-12-08: planning pass after #747. #921 measured a 300-turn session: opening it after the window loads took 6.5 to 7.9 s and choosing it again 6.0 to 7.3 s, because the window kept no transcript between switches, so Core sent the whole session again each time, and the resend arrived as some 200 to 290 updates, each rendering the whole transcript again. Decided: the window keeps what it showed of each session until it is next loaded and asks Core only for what came since (R18), and a session's events taken afresh show all at once when the window has caught up with what Core held, with what it showed before, or a loading note, until then (R19). Precedent: Claude Desktop shows a conversation chosen again as it was left, and opens a long one whole rather than filling it in in front of the person. Nothing is capped. Before, the window held only the shown session's transcript; now it holds every shown session's, and #927 measured what that costs: after #747's live check showed ten 300-turn sessions, the window's script heap was 10.2 MiB, against 12.8 MiB on `main` holding one, so the growth is within a run's variation. How fast each must be is the tickets' to measure, with #747's live check, not a requirement's. A call the owner can overrule. FLOW-READ-TRANSCRIPT-R18 and R19 added; no requirement retired or reworded.
- 2026-11-28: from #695 inbox (#694): R03 has a `mailto` link open in the system's default handler and was silent on an address that holds a `"` or a space, which parsing keeps in an email address where it escapes them in a web address's path and query. The system hands the address to the mail app on that app's command line, often in quotes, where either could end it and let the link add an option of its own. Decided, as #694 built it: such an address reaches the system with each `"` and space escaped, as an email address's own rules allow (RFC 6068), so it still names the same recipient and fields (R17). No fixture records what Claude Desktop does with such a link, so the ground is what serves the people `PRD-ERSA` names: a link is text the agent may have taken from anywhere, and nobody should have to judge one before choosing it. R03 was only silent, so it stands and R17 is added beside it. The requirement says what reaches the system for an email address, which is what the code and its test show, and no more: what a web address may still carry there, and what else of this the tests leave unseen, is #696. FLOW-SIGN-IN-R04 needs nothing added: a sign-in address that is cut is not opened in the browser, which is how #694 was a defect against it as written. A call the owner can overrule. FLOW-READ-TRANSCRIPT-R17 added; no requirement retired or reworded.
- 2026-11-14: from #394 inbox: Built so far no longer describes the guess from a target's spelling, since `tool.requested` carries `target_kind` (PROTO-AGENT-EVENTS-R26). No requirement IDs changed.
- 2026-11-14: from #385 inbox: Built so far says diff cards and the stopped state are built; a call whose turn ended with its permission request still open shows as stopped, and whether the turn's end closes the request is FLOW-APPROVE-PERMISSION's open question. No requirement IDs changed.
- 2026-11-14: from #360 inbox: a call with no result when its turn or session ends shows as stopped (FLOW-READ-TRANSCRIPT-R16 added); a call already running when its session is opened shows as running with no clock until its result, which R06 already says; a target is a path when its event says so (PROTO-AGENT-EVENTS-R26), R08 unchanged; Built so far added.
- 2026-11-13: from #355 inbox: an image with no alternative text shows its address as the link's text; Copy says it copied only once the clipboard has taken the text; a table's header row reads as part of the paragraph before it until its delimiter row arrives, which is the table arriving and not earlier text changing (R05 unchanged). FLOW-READ-TRANSCRIPT-R14 and R15 added.
- 2026-11-13: from #351 inbox: a diff says when its change is made at every occurrence of the text, so the user sees a change's reach before allowing it. An open question on a subagent's calls in a session opened from its record. FLOW-READ-TRANSCRIPT-R13 added.
- 2026-11-13: created ready for M1's transcript: formatted text, tool cards and diff cards, from the owner's Main board and Claude Desktop, under the owner's decision that `docs/design/TRANSCRIPT.md` is approved as a page (owner, 2026-11-13). Code stays without syntax colors and diffs without line numbers for now. FLOW-READ-TRANSCRIPT-R01 to R12 added.
