# Antigravity: lessons for later

Seen on 2026-12-15 in research runs of Antigravity CLI 1.5.31 on Windows, signed in on a Google AI Pro plan, each run in a new empty folder. The runs were not recorded as fixtures, so each line is a lead to confirm from a recording, not evidence a requirement can rest on. Ersa does not use this mode (ADR 0055).

## Headless print mode

Stream input and output (`--input-format stream-json --output-format stream-json`), one process, many turns.

- **Shape.** One `init`, then `step_update` lines (a step's index, type and state, text as it arrives, a tool's name, parameters and output, token counts), then a `result` for each turn. Every line carries the conversation's id. Output arrives over a pipe with no terminal.
- **Permissions.** In the default mode a shell command and a file write both ran with nothing sent to the host. The vendor's page says a call that needs approval is denied instead. Either way the host is never asked, so nothing can reach the shelf.
- **A message during a turn** waited: the turn finished, and the message ran as the next turn.
- **Interrupting.** A control request in Claude Code's shape is an error, reported after the turn finishes, and it ends the process. Nothing on the input stream stops a turn.
- **Not seen on the stream:** reasoning text, a title, the context window's size, the lists of models and modes, cost.
- A prompt on the command line together with stream input is refused at once with exit 2.

## The Agent Client Protocol server

Recorded since: PROTO-ANTIGRAVITY-ACP holds what it does, from `docs/briefs/protocol/fixtures/antigravity/`.
