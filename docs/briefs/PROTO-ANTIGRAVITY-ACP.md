---
id: PROTO-ANTIGRAVITY-ACP
type: protocol
title: Antigravity over the Agent Client Protocol
status: ready
references: [PROTO-AGENT-EVENTS, PROTO-CORE-API, PROTO-HARNESS-TOOLS, FLOW-ARCHIVE-DELETE-SESSION]
adrs: [0004, 0028, 0031, 0042, 0047, 0055, 0061, 0062]
---

# Antigravity over the Agent Client Protocol

How the Antigravity adapter drives the person's own Antigravity CLI through its Agent Client Protocol server and maps what it sends onto `PROTO-AGENT-EVENTS` (ADR 0055). The aim is parity with Claude Code: what a person does with a Claude Code session in Ersa, they do the same way with an Antigravity one.

**Evidence.** The recordings of the real server, CLI 1.5.31 on Windows, in `protocol/fixtures/antigravity/1.5.31/`; "fixture 03" below is `03-history-and-list` there. Two were made on CLI 1.6.7, `1.6.7/00-tool-servers-again` and `1.6.7/01-rename-ways`, called fixtures 1.6.7/00 and 1.6.7/01. Each line of a `.jsonl` holds one message with its direction, its process and its time; the `.meta.json` holds the command line, the steps, what was skipped and, in fixtures 22, 24 and 1.6.7/01, what the CLI's own commands printed or answered. The home folder, the login and the plan are placeholders, and a list's entries for other folders were left out and counted. "The vendor's page" is https://antigravity.google/docs/cli/acp.md, and "the reference page" https://antigravity.google/docs/cli/reference, both read on 2026-12-22; "the conversations page" is https://antigravity.google/docs/cli/conversations/, read on 2026-12-26. What no recording shows is under Not observed.

## Parties

The adapter is the client and `agy acp` the server. Each session has a server process of its own, which the adapter starts and ends (ADR 0055). The probe, a listing and a read of a session's history each run on a process of their own that ends with the read, and a deletion asks for the list on processes of its own. A rename alone goes another way, through the CLI's hub (Renaming). Two processes on one folder run side by side without disturbing each other (fixture 04). The CLI can also keep a process per session behind one server (`--process-per-session`, fixture 05); Ersa does not pass it, since each of its servers holds one session.

## Transport and framing

JSON-RPC 2.0 over stdio, one message a line, requests in both directions. The adapter numbers its own requests; the server's have string ids (`"1"`). Closing stdin ends the server, with exit code 0 (every fixture). A line that is not JSON projects to `backend.passthrough`. Ersa's id for a request of the server's, a permission or a question, is `<toolCallId>/<the request's id>`: the server counts its requests from `"1"` in each process, and a view can hold more than one process's run. The server waits for the answer to each of its requests, so one the adapter does not serve is answered with JSON-RPC's own error, "Method not found" (-32601), and not left (R33).

The program is `agy`, found as PROTO-CORE-API-R148 says, and its version is what `agy --version` prints (fixture 00). The server started with only a minimal environment (fixture 00), so the adapter adds nothing to the environment it inherits and removes nothing from it: the variables that choose a sign-in or a provider are the person's own configuration. A hub alone is given one more, its token (Renaming).

## Messages

### Opening

1. `initialize` with `protocolVersion` 1 and the client capability `elicitation: { form: {} }`, without which the agent's questions have no form to arrive in (Questions). The answer gives `agentInfo.version`, the CLI's version, and the session methods offered: `load`, `resume`, `list`, `fork`, `close`.
2. `session/new`, or `session/resume` for a session that exists, each with `cwd` and the tool servers the session gets (`mcpServers`, Tool servers). The answer names the session (`sessionId`), its current model, thinking level and mode, and the values each can take (`configOptions`).
3. The model, the thinking level and the mode Core named, in that order, since the levels depend on the model (Controls). A value Core did not name is left to the server.

A resume is a `session/resume` in a new process: the conversation goes on from where it stood, and the server repeats none of it (fixture 13). `session/load` goes on from there too, but repeats the conversation before it answers (fixtures 02 and 03), so only a read of the history uses it (Session record). A resumed session comes back with the server's own model, level and mode, whatever it was left with: one left in `plan` came back in `default` (fixtures 13 and 21). So the adapter sets all three as for a new session.

The server names a new session itself and takes no id from Ersa. A session closed before its first message is not in the server's list (fixture 00), so Core can hold an id the server no longer knows. Core looks for a session in the list before it resumes it, and for one that is not there the adapter opens a new session at once: asked to load such a session, the server took a minute and answered with no models (fixture 12). Any other session it asks to resume, and a refusal, which for an id the server does not know came in about a second with the error -32603 (fixture 21), fails the start, so a conversation is never replaced by an empty one without anyone being told (R41, R42).

No step asked whether the folder is trusted, though each folder was new (every fixture). The vendor's page says the server runs the workspace's hooks, and names no switch that leaves the workspace's configuration out. So the adapter cannot run a session in a project the person does not trust without running what ADR 0028 keeps from running, and it opens none there, to read or to start (R08).

### A turn

| The server sends | Projects to |
|---|---|
| `agent_message_chunk` | `assistant.text`; chunks with one `messageId` are one block (fixture 01) |
| `agent_thought_chunk` | `assistant.thinking`; it can share its `messageId` with the text that follows (fixture 09) |
| `tool_call` | `tool.requested` |
| `tool_call_update` with `status` `completed` or `failed` | `tool.result`; any other status is passed through |
| `usage_update` | `usage.updated` |
| `session_info_update` with `title` | the session's title, from the backend; it can arrive after the turn's end (fixture 03) |
| `current_mode_update`, `config_option_update` | what the session reports as its mode and model |
| `available_commands_update`, anything else | `backend.passthrough` |

`messageId` is `step-<n>`, the message's place in the session. It is unique within one session only, and two processes that write one session give the same number to different messages (fixture 02).

The answer to `session/prompt` ends the turn: `stopReason` is `end_turn` or `cancelled` in the recordings, and the protocol also has `max_tokens`, `max_turn_requests` and `refusal`.

**A message during a turn** is a second `session/prompt`, and it steers the turn. The server answers the first prompt at once, with `end_turn` and no `usage`, finishes the text under way, then answers the second message and its prompt (fixture 06). It is one turn, and the server's token counts run on through it. An answer that ends a turn carries `usage`, a canceled one's too; the steered prompt's does not. That tells the two apart when a message is written just as a turn ends: the turn has ended, and the message starts the next. The text under way goes on in the same block after the message. The server takes the message at once, so nothing waits in the backend.

A turn runs for as long as a prompt is unanswered, so a session is working or idle by its prompts, except while a permission request or a question waits on the person (Permission requests, Questions). No recording has a prompt answered with an error; the person needs the server's reason then, since the turn's end has no words of its own.

**Interrupting** is the notification `session/cancel`. The turn ends within milliseconds with `cancelled`, a pending permission request is answered with the outcome `cancelled` and its tool call ends `failed`, and the next prompt works (fixture 06).

### Tools

A call carries `toolCallId`, `name`, `kind`, `title`, `rawInput` and, for one that touches files, `locations`; its end carries `content` and `rawOutput`. Recorded: `run_command` (kind `execute`), `write_file` (`edit`), `read_file` (`read`) (fixture 01), `edit_file` (`edit`, fixture 14), `ask_question` (`other`, fixture 09) and a tool server's tools (`other`, fixture 10).

| Kind | `target` | `edits` |
|---|---|---|
| `execute` | `rawInput.CommandLine`, a `command` | none |
| any other, with `locations` | the first location's path, a `path` | for `write_file`, one with `new_text` from `rawInput.Content` and no `old_text`; for `edit_file`, one with `old_text` from `rawInput.Target` and `new_text` from `rawInput.Replacement`, and none when the call lacks either |
| any other | none | none |

The result's `content` is the text blocks of the update's `content`, joined into one string with a newline between them; a write's or an edit's is a diff, and the request already shows the change (fixtures 01 and 14). An edit's diff gives the whole line, `colour: red` to `colour: blue`, where its call gives the words alone, `red` to `blue`, and the card shows the call's. An image block is not carried: none is recorded, and a tool server's picture arrived as text (fixture 10). Both events carry the call's id as the message's id, as its history does (R29), and neither a `display_name` nor a `duration_ms`, as Claude Code's carry none.

A command run in the background, past the wait its call names, holds its turn open: the agent said it had started, the prompt stayed unanswered until the command ended half a minute later, and the agent spoke again before the answer (fixture 14). No recording has a command end after its turn. Should one, its card still finishes, since a call and its ending are projected whether or not a turn is running.

A path comes with backslashes in a call's input and as `/C:/…` in its end, its title and the session list. The adapter gives the paths it states, a `target`, an edit's and a session's folder, in the host's own form. A call's `input` and a result's `content` are the tool's own and stay as sent.

### Permission requests

`session/request_permission` holds the tool call and two options: `allow` (`allow_once`) and `deny` (`reject_once`) (fixtures 01, 08, 10). No recording offers to allow from now on, and the vendor's page names only Allow and Deny. So the shelf offers the two, with no suggestions. The request's `description` is `rawInput.toolSummary`, the agent's own few words for the call. The answer has no place for a message or a changed input.

A permission request or a question that waits holds the session at `waiting_user` (R38), one that comes with no prompt unanswered and one still pending as its turn ends included; neither is recorded. A request without a call id or a name is shown all the same, since the server waits on it.

A deny ends the turn: the call ends `failed`, the prompt is answered `end_turn`, and the agent says nothing more (fixture 08). The person writes what to do instead as the next message.

What asks, in a new folder (fixtures 01, 08, 10, 11, 18, 23, 1.6.7/00):

| Mode | A command | A write in the folder | A tool server's tool |
|---|---|---|---|
| `default` | asks | does not ask | asks |
| `accept-edits` | asks | does not ask | not recorded |
| `auto` | did not ask (`echo`, a timer) | does not ask | asks (CLI 1.6.7 alone) |
| `plan`, once the person has approved | asks | does not ask | not recorded |

Reading a file did not ask. The server describes `default` as asking before edits, which no recording shows for a write inside the folder. The person's own rules in the CLI's settings apply first (the vendor's page).

**What Auto skips.** The vendor's sandbox page (https://antigravity.google/docs/sandbox, read on 2026-12-28) says Auto runs a command without asking inside the CLI's own terminal sandbox, which has no network by default. A command that has to run outside it, as some package installs and commands that reach a server do on Windows, is judged each time: one the CLI finds safe and reversible runs, and one it finds irreversible asks. With allow once the only yes, each asks again unless a rule in the CLI's settings allows it. How often real work asks is not recorded (Not observed). A request can say why it came: those in `accept-edits` and `auto` carry `_meta.antigravity.autoReview` with `decision` `escalated`, the `mode` the session was in and a `trigger` (fixtures 08, 23 and 1.6.7/00), while those in `default` and `plan` carry none (fixtures 08 and 18). The `mode` it names is the one last set, not the one the turn follows (Controls): a turn begun in `default` still asked for an `echo` after the change to `auto`, and the request named `auto` (fixture 23). So where a request in a session's raw log carries it, it says which mode had been set; where none does, that settles nothing.

**Plan mode.** The agent writes its plan with `write_file`, unasked, to `implementation_plan.md` in the CLI's own folder for the session, then asks in its text for a review, and the turn ends (fixture 11). There is no request to approve and the mode stays `plan`. Ersa shows what the backend sends: the plan as that call's edit, and the text. The person approves in their next message, which was enough for the agent to carry the plan out, with the mode still `plan` after it (fixture 18), and leaves plan mode with the mode control.

### Questions

The agent asks with `elicitation/create`, `mode` `form` (fixtures 09 and 16). `requestedSchema.properties` holds, for question n, `q<n>`, whose `title` is the question and whose `oneOf` lists each option's `const` and `title`, and `q<n>_other`, free text. Where several may be chosen, `q<n>` is of type `array` and lists the options in `items.anyOf` (fixture 16). The answer is `{ action: "accept", content }` with the chosen `const`, or a list of them, under `q<n>`, or the person's own words under `q<n>_other`. Declining is the protocol's `{ action: "decline" }`. The question also shows as a call of the tool `ask_question`.

A question that takes several and has none chosen is answered `[]`, which no recording shows. An answer that holds both `q<n>` and `q<n>_other`, as the recorder's do, reads as the option: fixtures 09 and 15 do not show which the server took. An elicitation with no `toolCallId`, which is not recorded, is shown all the same, since the server waits on it: its id is `/<the request's id>`, with an `error` with code `protocol` and the line in `backend.passthrough`. Own words given as a list, or for a question with no `q<n>_other`, are refused as `invalid_state`, leaving the question pending.

### Controls

`session/set_config_option` sets `model` and `thought_level`, and `session/set_mode` the mode; each works on a running session, and the answer or the update after it gives the new state (fixtures 01, 07, 08, 11).

- **Models** are the server's own list. Each model's levels are in the answer to setting it: `low`, `medium`, `high`, and `xhigh` for the Gemini models but Carbon; the two Orchestrator models have no `thought_level` at all (fixture 07). The level carries over to the next model, but not across an Orchestrator model: the one after it came back at `medium` where `low` had been set (fixture 07). So the adapter sets the level again after a change of model.
- **Modes** are `default`, `accept-edits`, `auto` and `plan`, each with the server's own description (fixture 00). Ersa shows its names and descriptions. The vendor's page says Auto is offered only where the CLI has it; where the server refuses a mode, the start or the change fails with the server's reason.

**A change of mode during a turn** waits for the next one, though the server takes it at once: the answer and `current_mode_update` came within milliseconds, and the turn went on as it had begun (fixture 23). A turn begun in `default` and changed to `auto` asked for each later command, whether the change came while a request waited or while a command ran, and the request that waited was not taken back. A turn begun in `auto` and changed to `default` ran its later commands without asking. The next turn followed the new mode. So the mode the session reports (R40) can be ahead of what the running turn does, and the adapter says which mode the turn follows until it ends (R47), for every pair of modes, though only those two are recorded. It works that out from its own lines, since the server gives nothing that says it: a request names the mode last set (Permission requests). A change on a resumed session, made before its first message, held for that message.

On a running session too, a model with no levels is sent none, as at the start (R02). When the level can't be set again after a change of model, the change fails with the server's reason, though the model did change; no recording shows the server refusing one.

The adapter states the modes and the levels' labels as its knowledge of the tested versions, as every adapter does (PROTO-CORE-API, `backend.list`). The models, each one's levels, and the default model and level come from a probe: a server that runs and opens a session in a new empty folder, sets each model in turn, and closes the session with `session/close`. The folder is made for the probe and removed after it: Core's own can be whatever folder it was started from, a project the person does not trust among them, and the server runs a folder's hooks (ADR 0028). No prompt is sent, and a session closed without one is not listed afterward (fixture 00).

### Signed out

The reference page says `agy login --status` exits 0 when signed in, which fixture 00 shows, and 1 when not. The vendor's page says a request without a sign-in fails with "Authentication required" (-32000). The probe takes either as signed out, and any other exit of the status command as no answer, so it goes on to ask the server. Until a recording shows the CLI's sign-in, the adapter has none to start (PROTO-CORE-API-R157), and the person signs in with `agy login` in a terminal.

### Attachments

An image goes as an `image` block with base64 `data` and its `mimeType`: PNG and GIF are recorded, a PNG of about 6 MB among them (fixture 09), and so are JPEG and WebP (fixture 17). The vendor's page allows 20 MiB for each. A file or a folder goes as a `resource_link` with its `file:///` address and its name, which the server took without a request to read it (fixture 09). The address is percent-encoded as UTF-8, and a folder's ends in `/`, which is how a file is told from a folder when a sent message is read back (fixture 09's folder, written by the recorder without one, reads as a file); a file's link names no `mimeType`, since Ersa would have to make one up. A message with attachments and no text has no text block. The server took all four, and the agent read the file at its encoded address (fixture 19). A workspace on a network share is the exception to the three slashes: its address names the server, as in `file://nas/team/repo/src/a.rs`. The vendor's limit is Ersa's limit for one image; Core's total of 10 MB for a message's images (PROTO-CORE-API) applies below it.

### Usage

`usage_update` carries `used`, the tokens the conversation holds, and `size`, the model's context window, which changes with the model (fixture 07). During a turn it also carries `_meta.antigravity.turnUsage`, the tokens of all the turn's model calls together, so its totals can exceed `used` (fixture 01). No recording has a cost, a usage window or a rate limit.

### Tool servers

`session/new`, `session/load`, `session/resume` and `session/fork` take tool servers: a process to start, or an HTTP address; none over the connection itself (fixtures 00, 10, 1.6.7/00). A server's tool is named `mcp_<server>_<tool>`. So Ersa's own tools reach an Antigravity session as a process the CLI starts: the program Core gives for the session's run, declared as `ersa` (PROTO-HARNESS-TOOLS, Parties). A load that reads history, a listing and the probe run no tools and declare none. The agent named no tool of its own that lists sessions (fixture 10), so it gets Ersa's `list_sessions`; its `send_message` is for its own subagents, and no recording has it reach another session, so Ersa tells it of no way to message one; and a tool the server is to load from the start says so itself, with the vendor's `alwaysLoad` key, under its prefix, in its `_meta`, as fixture 1.6.7/00's tools did, since the server loads a client's tools on demand otherwise.

What the server does with one given as a process (fixture 1.6.7/00):

- **Start.** A new, a forked and a resumed session each started a process of their own for it, given the variables its declaration names beside those the server inherited.
- **Permission.** Each call asked, `auto` included, and allowing one did not cover the next, even of the same tool in the same turn.
- **Time.** A call that had no answer after 180 seconds ended `failed` with the text `MCP tool call to server "ersa" timed out after 3m0s: context deadline exceeded`, and the tool server was sent `notifications/cancelled` for it. The agent said so and the turn ended. The answer that came 20 seconds later changed nothing. Ersa's server drops the call on that notification and answers nothing (PROTO-HARNESS-TOOLS-R15), so a tool of Ersa's has 180 seconds here. A `start_session` cut off so is canceled: what it made is removed unless the new session's backend already ran (PROTO-HARNESS-TOOLS-R09), so an agent that tries again starts nothing twice.
- **Stop.** `session/cancel` during a call ended it `failed` and sent the tool server `notifications/cancelled`; the turn ended `cancelled`.
- **End.** The process ended when the session's own process ended or was killed. `session/close` alone left it running, for the 5 seconds the recording waited and until the session's process ended.

## Session record

The record is the backend's (ADR 0042), and Ersa reads it only by asking the server.

**The list.** `session/list` gives each session's id, `cwd`, `title` and `updatedAt`, the time of its last turn, and no creation time, model, level or mode (fixture 03). On 1.5.31 it does not filter by folder: whatever `cwd` it was given, and with none, it returned the folder's session among other folders' (fixture 03). So the adapter asks for the whole list and picks a folder's sessions itself. Core asks for many folders and sessions side by side, so one answer serves every ask that comes while it is on its way. The protocol lets a server give a list in pages, each naming the next in `nextCursor` (https://agentclientprotocol.com/protocol/session-list, read on 2026-12-25). No recorded answer does, but the adapter reads to the last page, since a session missing from the list is taken to have no record (R42). The adapter keeps no copy after that: the list is the backend's. A first list took about 1.5 seconds with its process's start (fixture 03).

**History.** A process of its own loads the session, and the lines before load's answer are its history: `user_message_chunk` with neither an id nor a time, each tool call as one `tool_call` that has already ended, with its result and the same `toolCallId`, and each reply whole under its `messageId` (fixtures 03 and 15). A denied call has ended `failed`, a question is the call `ask_question`, a message sent during a turn comes after the reply it cut short, and a canceled turn's reply stops where it did (fixture 15). It has no times, no turn ends, no permission requests and no images: a message that held one comes with its text alone, so the history shows none (fixture 15). The process runs in an empty folder and names the session's own in the load, since a put-away workspace's folder is gone; a load from another folder repeated the conversation, with the session's folder there and with it gone (fixture 20). A session the list does not hold is not loaded, for the minute that takes (Opening).

A load ran none of the folder's hooks (fixture 15). In the process that loaded, the session's `updatedAt` was then a second or two later than before (fixtures 15 and 20). That is not the load's own time, since loads 7 and 16 seconds after the turn gave the same one, and a new process's list had the old time again (fixture 20). Ersa lists on a process of its own, so for it such a session keeps its place in the list and its record's version.

**Deleting.** The server offers no way to delete a session (fixture 03's notes list it as skipped); the CLI's own command does it: `agy conversations clean --yes <id>`, which exits 0 and says what it matched and deleted, and a new process's list no longer holds the session (fixture 22). Core has ended the session's process by the time it asks (PROTO-CORE-API, `session.delete`).

The command also takes a prefix of an id (the conversations page), and what it deletes is gone for good, so the adapter gives it only an id that the server lists, whole. A dry run first would show the same row for the same id, so there is none. A session the server does not list, one never prompted or one deleted in a terminal, counts as deleted, as for Claude Code (PROTO-CLAUDE-CODE-STREAM-R33), and Core removes its own.

Whether the session is gone is read from the server's list, not from what the command prints: it deletes a session's subagents before the session (the conversations page), so it could say it deleted something and leave the session, and what it prints then is not recorded. A deletion that fails can be asked for again, which finds the session gone or deletes it. The subagents' conversations are the session's own, as Claude Code's subagent transcripts are. The reason leaves out the command's table, which holds the session's title.

The command runs in an empty folder: Core can have deleted the session's own by then, and it can be one the person does not trust. A deletion opens no session, so it needs no trust (R08). Core gives a deletion 30 seconds, and nothing may be deleted once it has told the person that it failed (PROTO-CORE-API-R91), so the adapter ends its command before that.

**Renaming.** The server offers no way to rename a session (fixture 03's notes list it as skipped), and the CLI's own `/rename` works in its own screen alone: in print mode and in streaming JSON it exited 2, saying that it is not available there, and no title changed (fixtures 24 and 1.6.7/01). The CLI's hub can (ADR 0061): `agy --hub --hub-port <port>`, a web service on this machine that the vendor's page (https://antigravity.google/docs/cli/hub) says never opens a browser by itself; the owner saw none open during fixture 1.6.7/01. It takes the token each call must carry from the variable `ANTIGRAVITY_SERVER_CSRF_TOKEN`. Ersa makes one for each rename and never gives it as an argument, which other programs can read.

Once `GET /healthz` answers 200, `POST /product.v1.ConversationService/UpdateConversation` with `{ conversationId, annotations: { title } }`, the header `Connect-Protocol-Version: 1` and the token in `x-antigravity-csrf-token` sets the title. Fixture 1.6.7/01 has it for a session that was closed, for one open in another process, and for one with no message yet. Each later list gave the new title, a load and a resume announced it, and the process that had the session open announced it at its next prompt. No title of the CLI's own replaced it, in the first turn of the session renamed before it included. A title of 300 characters came back whole. The hub answered within half a second of its start. None of the folder's hooks ran while one was up, and a session whose turn had been cut off stayed idle, so a rename starts no work and, opening no session, needs no trust (R08).

Core gives a rename 30 seconds, and nothing may be renamed once it has told the person that it failed, so the adapter ends its hub before that. A stopped session is looked for in the server's list first, since what the hub does with an id it does not know is not recorded. The hub came with CLI 1.6.0; an older CLI ends at once, and the rename says which version it needs.

A session renamed before its first message is listed, with `0001-01-01T00:00:00Z` as its `updatedAt` (fixture 1.6.7/01), where one never renamed is not. It has no turn to go on from and no last activity, so Ersa takes it to have no record, and starting it again opens a new session in its place, without the name. It can still be renamed and deleted.

**What the server cannot do.** Nothing says that another process has a session open: a second process loaded and prompted one the first still held, with no error to either, and the first never heard of the second's turn (fixture 02). The backend has no register to ask, so the adapter reports a session as not open elsewhere (PROTO-AGENT-EVENTS, `session.notice`), and Ersa gives no warning when a session is also open in a terminal. Archiving is Ersa's own mark and works as for any session.

**Forking.** `session/fork` works in a process that has not loaded the original, and into another folder, as a fork into a new isolated workspace needs (FLOW-FORK-SESSION-R05): the fork held as many tokens as the original, and a command in it ran in the new folder (fixture 13). It opened with the server's own model, level and mode, and the list gave it the new folder and, for a title, the original's first message. The adapter does not fork yet (Open questions).

## Sequencing

```mermaid
sequenceDiagram
    participant A as Adapter
    participant S as agy acp
    A->>S: initialize
    S-->>A: agentInfo, capabilities
    A->>S: session/new or session/resume
    S-->>A: sessionId, configOptions
    A->>S: model, thought_level, mode
    A->>S: session/prompt (1)
    S->>A: tool_call, session/request_permission
    A-->>S: allow
    S->>A: tool_call_update completed, agent_message_chunk
    A->>S: session/prompt (2), a message during the turn
    S-->>A: (1) end_turn, no usage: the turn goes on
    S->>A: agent_message_chunk, usage_update
    S-->>A: (2) end_turn with usage: the turn ends
```

A title, usage or settings update can come at any time, after a turn's end included.

## Versioning

Tested on 1.5.31, the minimum and the maximum. The protocol's version stays 1 while methods are added, so the version that counts is `agentInfo.version`. CLI 1.6.7 has two recordings, whose handshakes give the same capabilities; nothing else is recorded there, so it is not yet in the tested range. Renaming is recorded there alone.

## Conformance

The adapter's tests replay every fixture that holds a turn through its projection, with a golden file for each, and drive a stand-in server that answers as the fixtures do. Fixtures 03, 15 and 20 were recorded for the load of a session, so their golden is of the history it gives, and none is of their live turns, whose lines are of kinds the other goldens hold. Fixture 24's turns hold nothing the other goldens lack, so it has none. Fixtures 00 and 12 hold no turn and have none.

## Requirements

Starting and stopping:

- **PROTO-ANTIGRAVITY-ACP-R01**: The adapter shall run each session on an `agy acp` process of its own, sending `initialize` with protocol version 1 and the `elicitation.form` capability before anything else.
- **PROTO-ANTIGRAVITY-ACP-R02**: When a session starts or is resumed, the adapter shall set the model, then the thinking level, then the mode that Core named, before it reports the session ready; it shall send no level for a model whose options hold no `thought_level`, and nothing for a value Core did not name.
- ~~**PROTO-ANTIGRAVITY-ACP-R03**~~: retired 2026-12-25, see PROTO-ANTIGRAVITY-ACP-R41.
- **PROTO-ANTIGRAVITY-ACP-R41**: When Core names a session to continue, the adapter shall open it with `session/resume` in the session's own process, so that nothing said before is repeated, and a resume the server refuses, for whatever reason, shall fail the start and open no other session.
- **PROTO-ANTIGRAVITY-ACP-R04**: The answer to `session/new`, `session/resume`, `session/load` or `session/fork` shall project to one `session.started` with the session's id, the CLI's version from `agentInfo` and the current model.
- **PROTO-ANTIGRAVITY-ACP-R05**: When the server answers a request of the start with an error, or gives no answer to one within 60 seconds, the start shall fail with the server's message, or saying that it did not answer.
- **PROTO-ANTIGRAVITY-ACP-R06**: When the server answers a request of a session with "Authentication required" (-32000), the adapter shall report an `error` with code `authentication_failed` and action `log_in`.
- **PROTO-ANTIGRAVITY-ACP-R07**: When Core stops a session, the adapter shall close the server's stdin and return once the process has exited, ending its process tree if it has not exited in time.
- **PROTO-ANTIGRAVITY-ACP-R08**: When the session's project is not trusted, the adapter shall open none of the project's sessions, for a start or to read its history, and shall say that Antigravity runs a folder's own hooks, so it needs a project the person trusts.

A turn:

- **PROTO-ANTIGRAVITY-ACP-R09**: A prompt written while no prompt is unanswered shall project to `turn.started` and `user.message`; one written while a prompt is unanswered shall project to `user.message` alone, in the running turn.
- **PROTO-ANTIGRAVITY-ACP-R10**: The answer to a prompt shall project to `turn.completed`, unless it is `end_turn` without `usage` while a later prompt is unanswered, which shall project to `backend.passthrough`; the outcome shall be `success` for `end_turn`, `interrupted` for `cancelled`, `max_turns` for `max_turn_requests`, and `error` for any other stop reason or an error answer; when a later prompt is still unanswered as a turn completes, a `turn.started` shall follow.
- **PROTO-ANTIGRAVITY-ACP-R11**: Text chunks with one `messageId` shall project to `assistant.text` events of one block, whose text grows, ending with one `final: true` when a chunk with another `messageId` or a tool call comes or the turn ends, and by nothing else, a message the person sends included; thought chunks shall do the same as `assistant.thinking`, in a block of their own even when they share the text's `messageId`.
- **PROTO-ANTIGRAVITY-ACP-R12**: A `tool_call` shall project to `tool.requested`, and its update with status `completed` or `failed`, or the `tool_call` itself when it already has that status, to one `tool.result`, an error when `failed`, with the target, edits and content that Tools gives, whether or not a turn is running; an ending of a call that has no `tool.requested`, or has its result already, shall project only to `backend.passthrough`.
- **PROTO-ANTIGRAVITY-ACP-R13**: The adapter shall give every path in a `target`, in `edits` and in a session's folder in the host's own form, with none of the server's `/C:/` spelling, and shall leave a call's `input` and a result's `content` as the server sent them.
- **PROTO-ANTIGRAVITY-ACP-R14**: A `usage_update` shall project to `usage.updated` with `used` as `context_tokens`, `size` as `context_window` and, when it carries `turnUsage`, its `outputTokens` as `turn_output_tokens`.
- **PROTO-ANTIGRAVITY-ACP-R15**: When the server sends a title, the adapter shall report it as the session's title, whether or not a turn is running.
- **PROTO-ANTIGRAVITY-ACP-R34**: When a turn starts, the adapter shall report `session.state` `running`; when one completes with no prompt unanswered, `idle`; while a permission request or a question is unanswered, R38 gives the state instead.
- **PROTO-ANTIGRAVITY-ACP-R35**: A text or thought chunk that comes while no prompt is unanswered shall project to `backend.passthrough`.
- **PROTO-ANTIGRAVITY-ACP-R36**: When the server answers a prompt with an error other than R06's, the adapter shall report a recoverable `error` with code `backend_error` and the server's message before the turn's `turn.completed`.
- **PROTO-ANTIGRAVITY-ACP-R37**: When a turn completes while an earlier prompt is still unanswered, a `turn.started` shall follow, as for a later one (R10).
- **PROTO-ANTIGRAVITY-ACP-R16**: When Core interrupts a turn, the adapter shall send `session/cancel` and answer each pending permission request with the outcome `cancelled` and each pending question with the action `cancel`, projecting them as decided by the backend.
- **PROTO-ANTIGRAVITY-ACP-R40**: The adapter shall report as the session's model and mode those the server last gave: in the answer that opens the session, in the answer to setting a model or level, in `current_mode_update` and `config_option_update`, and as the mode of a `session/set_mode` the server accepted.
- **PROTO-ANTIGRAVITY-ACP-R47**: When the server accepts a `session/set_mode` written after the running turn's first prompt, naming another mode than the one the turn began in, the adapter shall report the mode the turn began in as the one the running turn follows, until the turn completes or the server accepts a change back to it; a message sent during the turn shall not change what is reported.

Asking the person:

- **PROTO-ANTIGRAVITY-ACP-R17**: A `session/request_permission` shall project to one `permission.requested` with the request id Transport and framing gives, the call's id, name and input, `rawInput.toolSummary` as its description when there is one, and no suggestions; one that lacks the call's id or name shall still project, with the name `unknown` where it has none, an `error` with code `protocol`, and the line in `backend.passthrough`.
- **PROTO-ANTIGRAVITY-ACP-R18**: When the person allows, the adapter shall answer with the option of kind `allow_once`; when they deny, with the option of kind `reject_once`; it shall send neither a message nor a changed input. It shall refuse as `invalid_state` an allow that carries a changed input or a suggestion, and a decision whose kind no option has, leaving the request pending.
- **PROTO-ANTIGRAVITY-ACP-R38**: While a permission request or a question is unanswered, the session's state shall be `waiting_user`; when the last is answered, the adapter shall report `running` while a prompt is unanswered, and `idle` otherwise.
- **PROTO-ANTIGRAVITY-ACP-R19**: An `elicitation/create` form shall project to one `question.asked` with each question's text and options, `multi_select` true for one of type `array`, and `takes_text` true for one that has an `_other` field; the person's answers shall be sent as `accept` with the option's `const`, or a list of the `const`s for a question that takes several, or their own words in the `_other` field, and their declining as `decline`.
- **PROTO-ANTIGRAVITY-ACP-R20**: When an elicitation is not a form of the shape Questions gives, the adapter shall answer it `cancel` and project it to `backend.passthrough`.

What the backend offers:

- **PROTO-ANTIGRAVITY-ACP-R21**: The adapter shall state the modes `default`, `accept-edits`, `auto` and `plan` with the server's names and descriptions, `default` marked, and the levels `low`, `medium`, `high` and `xhigh` with the server's names, and shall rank the modes from the one that asks most to the one that asks least as `plan`, `default`, `accept-edits`, `auto`.
- **PROTO-ANTIGRAVITY-ACP-R22**: The adapter shall report the models the server lists, each with the levels the server gives once that model is set, and none for a model without `thought_level`, and the model and level a new session begins with as the defaults, from a session it opens in a new empty folder, sends no prompt, and closes, removing the folder.
- **PROTO-ANTIGRAVITY-ACP-R23**: When `agy login --status` exits 1, or the server answers a request of the probe with "Authentication required" (-32000), the adapter shall report the backend signed out, with no models.
- **PROTO-ANTIGRAVITY-ACP-R24**: When Core changes a running session's model, level or mode, the adapter shall send the change at once, during a turn too, and return once the server has answered, failing with the server's reason when it refuses; after a change of model it shall also set again the level Core last named, when the new model has it.
- **PROTO-ANTIGRAVITY-ACP-R25**: The adapter shall take PNG, GIF, JPEG and WebP images of at most 20 MiB, sending each as an `image` block, and shall send a file or folder as a `resource_link` with the `file:` address of its place in the workspace (`file:///` and the path on the host's own disk; `file://`, the server and the path on a network share) and its name, in the order the person added them, after the message's text.
- **PROTO-ANTIGRAVITY-ACP-R39**: A prompt the adapter wrote shall project its attachments to `user.message`'s `attachments` in their order: an `image` block to an image with its media type and data, and a `resource_link` to a file, or to a folder when its address ends in `/`, with its path relative to the session's folder.

The session record:

- **PROTO-ANTIGRAVITY-ACP-R26**: The adapter shall list a folder's sessions from `session/list` asked with no folder and read to its last page, keeping only those whose `cwd` is that folder, compared as the host compares paths.
- **PROTO-ANTIGRAVITY-ACP-R27**: One `session/list` answer shall serve every listing and summary asked for while it is on its way, and none asked for after it.
- **PROTO-ANTIGRAVITY-ACP-R28**: The adapter shall give a session's title and last activity from its entry's `title` and `updatedAt`, and `updatedAt` as its record's version, an empty one when the entry has none.
- **PROTO-ANTIGRAVITY-ACP-R29**: The adapter shall read a session's history by loading it in a process of its own and projecting only the lines before load's answer: each user message, each tool call with its result, and each reply, with `toolCallId` or `messageId` as the message's id.
- **PROTO-ANTIGRAVITY-ACP-R30**: A session the list does not hold shall have an empty history, without being loaded, and no summary and no version.
- ~~**PROTO-ANTIGRAVITY-ACP-R31**~~: retired 2026-12-25, see PROTO-ANTIGRAVITY-ACP-R41 and PROTO-ANTIGRAVITY-ACP-R42.
- **PROTO-ANTIGRAVITY-ACP-R42**: When Core names the id of a session that has no record, the adapter shall open a new session in its place at once, asking for the old one neither to load nor to resume, and report the new id.
- **PROTO-ANTIGRAVITY-ACP-R43**: When Core deletes a session, the adapter shall ask for the server's list on a process of its own, which has ended before anything is deleted; when the list holds that very id, it shall run `agy conversations clean --yes` with it, in a new empty folder, and otherwise count the session as deleted and run no command.
- **PROTO-ANTIGRAVITY-ACP-R44**: The adapter shall report a session it ran the command for as deleted only when the command exited 0, without waiting for anything it left running, and a list asked for after it no longer holds the session, and shall otherwise fail with the command's exit code and what it printed, less its table; when either list can't be read, the deletion shall fail with that reason.
- **PROTO-ANTIGRAVITY-ACP-R45**: When Core calls a deletion off, the adapter shall start no command for it, and it shall end a command still running 25 seconds after the deletion began and report the deletion as failed.
- ~~**PROTO-ANTIGRAVITY-ACP-R46**~~: retired 2026-12-31, see PROTO-ANTIGRAVITY-ACP-R50.
- **PROTO-ANTIGRAVITY-ACP-R50**: When Core renames a session, live or stopped, before its first message too, the adapter shall run `agy --hub` for that rename alone, on a free port and in a new empty folder, with a token made for it in `ANTIGRAVITY_SERVER_CSRF_TOKEN` and in no argument, and once it is ready shall ask it to set that session's title and nothing else.
- **PROTO-ANTIGRAVITY-ACP-R51**: The adapter shall report a rename as done only when the hub answered the request with status 200, and shall otherwise fail with the hub's reason, or saying that renaming needs Antigravity 1.6.0 or later when the hub ended before it answered; a rename not done 25 seconds after it began shall fail; and the hub shall have ended, and its folder be gone, before the adapter reports either.
- **PROTO-ANTIGRAVITY-ACP-R52**: When Core renames a stopped session that the server does not list, the adapter shall report that it has no record and start no hub; a CLI that is missing shall be reported as that.
- **PROTO-ANTIGRAVITY-ACP-R53**: The adapter shall state that a title is one line of at most 300 characters.
- **PROTO-ANTIGRAVITY-ACP-R55**: A session whose entry gives `0001-01-01T00:00:00Z` as its `updatedAt` shall be taken to have no record (R30, R42) and be left out of a folder's sessions (R26), and shall be renamed and deleted as one that is listed (R43, R52).
- **PROTO-ANTIGRAVITY-ACP-R32**: The adapter shall end the process of a probe that has not finished in 60 seconds, and of a listing or a history read that has not finished in 30, and shall report the read as failed.

Ersa's own tools:

- **PROTO-ANTIGRAVITY-ACP-R48**: When Core gives a way in to the harness tools server as a program to start, the adapter shall declare it as the tool server `ersa`, with the program and its arguments as Core gave them, in `session/new` and `session/resume`; it shall declare no tool server otherwise, nor in a probe, a listing or a history read.
- ~~**PROTO-ANTIGRAVITY-ACP-R49**~~: retired 2026-12-31, see PROTO-ANTIGRAVITY-ACP-R54.
- **PROTO-ANTIGRAVITY-ACP-R54**: The adapter shall say that the backend has no tool that lists the person's sessions and none that messages them, and that each tool's `_meta` is to hold the vendor's `alwaysLoad` key, under its prefix, set to true.

The connection:

- **PROTO-ANTIGRAVITY-ACP-R33**: When the server sends a request with a method the adapter does not serve, the adapter shall answer it at once with the error -32601, "Method not found".

## Not observed

What a recording would settle. Each names what the adapter does until one does.

- **A folder whose name an address escapes**, such as one with a space. The adapter reads an entry's `cwd` as written.
- **A list long enough for a second page.**
- **An `edit_file` whose text occurs more than once in the file.** Fixture 14's occurred once, and its call has nothing that says how many it replaces. The card shows one change.
- **A command that ends after its turn**, and what arrives then, or when anything but a title, usage or settings arrives with no turn running. The agent's words that arrive so are not shown (R35), since nothing recorded says when a turn opened for them would end.
- **The address of a file on a network share**, which names its server.
- **A load of a long reply, or of a message with files.** The adapter shows each chunk as a block of its own, and no attachments.
- **`updatedAt` after a load of a session last used long before.** Fixtures 15 and 20 loaded theirs within seconds of its last turn. Were it to move in a new process's list too, opening an old session would bring it to the top.
- **A session whose server ended before its first message without `session/close`**, which is how Ersa stops one. Fixture 00's was closed. Should the CLI keep one and not list it, a deletion leaves it there.
- **A deletion from another folder than the session's.** Fixture 22's command ran in the session's own, and Ersa's runs in an empty one. Were the command to look only in its folder, every deletion would fail, with nothing deleted.
- **A deletion while another process has the session open**, such as a terminal. The conversations page says the command skips it. The deletion then fails with the command's words, after Core has deleted an isolated workspace's folder, since nothing tells the adapter of the other process before (What the server cannot do; FLOW-ARCHIVE-DELETE-SESSION, Variations and errors).
- **A deletion of a session with subagents**, and what the command prints for it.
- **A deletion ended part way.** The conversations page says subagents go before their parent, so what is left is still listed, and can be deleted again.
- **A rename during a turn, or within the first second of a session's first message**, when the CLI makes its own title. The adapter sends it at once, and reports whatever title the server announces after (R15).
- **Two hubs at once, or one beside a hub of the person's own.** Each of Ersa's has a port and a token of its own.
- **A hub asked for the title alone and ended at its answer.** The recorder read the conversation before and after.
- **The list of a new process for a session renamed before its first message**, and a resume of one. Ersa asks for neither (R55).
- **The hub on a CLI older than 1.6.0.**
- **Signed out, the CLI's sign-in from start to finish, and a rate limit.**
- **A message during a turn more than once.**
- **A cancel with no turn running.** The adapter sends it all the same, as it does for Claude Code.
- **A permission request or a question that arrives after a cancel and the answers to what was pending.** The adapter leaves it for the person, who can stop again.
- **A change of model or level during a turn.** The adapter sends it at once (R24), and whether the running turn uses it is not known.
- **A change to or from `accept-edits` or `plan` during a turn.** Fixture 23 changes between `default` and `auto` alone. The adapter takes each to wait for the next turn, as those do.
- **A message during a turn after a change of mode.** Whether the server goes on in the mode the turn began in or takes the new one is not known. The adapter goes on saying the old one, since saying nothing would tell a person who has left `auto` that the change is in force when it may not be.
- **A prompt written before the answer to a change of mode.** The adapter takes the change to be in force for it, since the server reads its lines in order.
- **A tool server whose program's path holds a space**, and a tool marked `readOnlyHint`. Fixture 1.6.7/00's program was `node` and its tools had no such mark. The adapter gives the path as it is, and the shelf shows whatever the server asks.
- **What Auto asks for beyond an `echo` and a write in the folder**: git, a build, a command that needs the network, a write outside the folder, and whether a command allowed once asks again. The adapter shows whatever the server asks.

## Open questions

- How an Antigravity session is forked, which the owner wants soon after the first version (2026-12-24): "we need parity, need to figure out how to support this, should look at vsix to see how it works with antigravity to support these features. Can ship v1 without, but should add right away". Fork is recorded (Forking) and not built, and the adapter refuses it until it is.
- How messages reach and leave an Antigravity session, with Ersa's own tools; an agent may write into one (ADR 0062). Asked for its tools, the agent named `send_message` and tools for its own subagents (fixture 10); whether `send_message` reaches another session is not recorded.
