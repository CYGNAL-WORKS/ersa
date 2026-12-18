# Antigravity: lessons for later

Seen on 2026-12-15 in research runs of Antigravity CLI 1.5.31 on Windows, signed in on a Google AI Pro plan, each run in a new empty folder. The runs were not recorded as fixtures, so each line is a lead to confirm from a recording (PROTO-ANTIGRAVITY-ACP), not evidence a requirement can rest on.

## Headless print mode

Stream input and output (`--input-format stream-json --output-format stream-json`), one process, many turns.

- **Shape.** One `init`, then `step_update` lines (a step's index, type and state, text as it arrives, a tool's name, parameters and output, token counts), then a `result` for each turn. Every line carries the conversation's id. Output arrives over a pipe with no terminal.
- **Permissions.** In the default mode a shell command and a file write both ran with nothing sent to the host. The vendor's page says a call that needs approval is denied instead. Either way the host is never asked, so nothing can reach the shelf.
- **A message during a turn** waited: the turn finished, and the message ran as the next turn.
- **Interrupting.** A control request in Claude Code's shape is an error, reported after the turn finishes, and it ends the process. Nothing on the input stream stops a turn.
- **Not seen on the stream:** reasoning text, a title, the context window's size, the lists of models and modes, cost.
- A prompt on the command line together with stream input is refused at once with exit 2.

## The Agent Client Protocol server

`agy acp`, newline-delimited JSON-RPC on stdio, one process.

- **Opening.** The server names itself with the CLI's own version, and reports: loading, resuming, listing, forking and closing sessions; images and audio in a prompt; tool servers over HTTP; signing out; and, as its own extensions, the plan's tier, text appended to the system prompt, and usage for each turn.
- **A new session** returns its models with the current one, its modes (default, accept edits, auto, plan), and reasoning levels, so the backend reports these lists itself. The model and the mode each changed on a session with one call.
- **Permissions.** In the default mode a shell command sent a permission request holding the tool call and two answers, allow once and deny once; the turn waited, and went on when allowed. A file write inside the session's folder did not ask.
- **A message during a turn** steered it: the first prompt's call returned as ended at once, the text under way finished, and the new message was answered next.
- **Canceling** ended the turn within milliseconds with a canceled stop reason.
- **Tool calls** arrive with a kind (edit, execute), a title, the raw input and output, and for a write its new text as a diff. A path is written with backslashes in a call's input and as `/C:/…` in its locations and in the session list.
- **Context and usage.** Updates carry the context used and the window's size, and token counts for each turn. No cost was seen.
- **Title.** The server sends the session's title a few seconds into the first turn.
- **History.** A second process loading the session replayed the user message, both tool calls with the same ids, and the reply with the same message id as the live stream, then the context reading and the title. Reasoning text was not replayed.
- **Listing.** A list asked for one folder, named with backslashes, returned every folder's sessions, each with its folder, title and time. Whether the other path form filters is unchecked.
- **Slash commands** arrive as a list when a session starts, the CLI's newer ones among them.
- **Not checked:** a question to the person, forking, renaming, deleting, tool servers handed over at start, images, a rate limit, signed out, and what the server does when the session is open elsewhere.
