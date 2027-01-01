---
id: PROTO-HARNESS-TOOLS
type: protocol
title: Harness tools server
status: ready
references: [PROTO-AGENT-EVENTS, PROTO-CORE-API]
adrs: [0014, 0037, 0051, 0052, 0062]
---

# Harness tools server

## Intent

The MCP tools Ersa exposes to every session's backend. It serves two: starting a session in its own isolated workspace, to a backend that can name the session it starts, and listing the person's sessions, to a backend with no tool of its own for it. It offers no tool for messaging the person: a session's updates stay in the session (ADR 0052). Later ones are named here so nothing is built beside them: where the backend's own tools don't reach, messaging sessions, since Claude Code's own tools reach other Claude Code sessions; session metadata; user-defined tools the owner adds; and the interface-driving tools for show-me (focus a pane, highlight a control, explain), which require visible per-invocation consent and can never operate permission controls. Permission requests do not go through this server: for Claude Code they arrive over the CLI's control channel (ADR 0014, `FLOW-APPROVE-PERMISSION`).

## Parties

The backend of a session calls; Core serves. For Claude Code the server is declared in `initialize`'s `sdkMcpServers` under the name `ersa`, and the CLI carries its traffic over the stdio control channel as `mcp_message` requests (ADR 0014; PROTO-CLAUDE-CODE-STREAM, Control channel). It needs no socket, port or token, and the calling session is known by construction: Core answers each call as the session whose control channel carried it.

A backend that takes a tool server only as a process to start, as Antigravity does (PROTO-ANTIGRAVITY-ACP, Tool servers), is given one: Ersa's own program, run so that it joins its input and output to a local endpoint of Core's and changes nothing they carry. Core opens one endpoint for each run of a session, open to this user alone, as Core's own is (PROTO-CORE-API, Transport and framing), and closes it when the run ends. So the calling session is known here too: it is the one whose endpoint carried the call. There is no port and no token. The endpoint's name is random so that runs don't collide, and is no secret, since a process that could use it could call Core's whole API; so it may stand in the command the backend is given and in the session's raw log. Over it the server speaks MCP's stdio form, a JSON-RPC message a line; a line that is not JSON gets the error -32700. A session whose endpoint can't be opened starts without the tools.

A session on a remote host reaches it over the same connection that carries its stdio; which Core serves it there, and so which sessions its tools can reach, follows ARCH-CORE's open question on the remote design.

## Messages

The server speaks MCP. It answers `initialize` in the protocol version the client asks for (`2025-11-25` when it names none), with `capabilities` `{tools: {}}` and `serverInfo` `{name: "ersa", version: <Core's version>}`. It answers `ping` with `{}`, lists its tools for `tools/list`, and runs them for `tools/call`. A method it does not have gets JSON-RPC error -32601, and a `tools/call` naming a tool it does not have gets -32602, as MCP has it, not an `isError` result. Core writes each `tools/call` to the diagnostic log with the calling session's id and the tool's name, never its arguments. Each tool's description says what it does in words an agent acts on; `start_session`'s says that the title becomes the new session's name. To a backend with a tool of its own for messaging sessions it says that the tool reaches the new session by that name, that a message sent that way carries the sender's address for the reply, and that a session started in a permission mode other than the caller's may have messages between the two held for the person's approval (FLOW-CO-WORK, Open questions). To one without, as Antigravity (PROTO-ANTIGRAVITY-ACP, Tool servers), it says that the two can't message each other, so the first message holds all the new session needs, and that the person answers it in Ersa. A tool's answer is MCP tool-result content: text for the agent, plus `structuredContent` where a tool says so. A refusal is a result with `isError` true whose text says why in plain words, for the agent to read and pass on.

### start_session

Starts a session in a new isolated workspace and gives it its first message, as Claude Desktop's sessions start one (`claude-desktop/session-tools-2026-12-04.txt`). The new session runs on the caller's backend under the title the caller gives (R02), so it is listed only to a session whose backend can rename one (PROTO-CORE-API-R197). A backend that can may still refuse a name, and what the start does then is below (R17, R18). Input:

- `title` (string, required): the new session's name, taken as `session.set_title` takes a title (PROTO-CORE-API-R70), then not empty and fewer than 60 characters, as Claude Desktop's title is.
- `message` (string, required, not empty): the new session's first message.
- `permission_mode` (string, optional): an id as `backend.list` lists it for the caller's backend on the caller's host (PROTO-CORE-API); left out, the caller's own (R03).

The new session runs with the caller's model and effort (R03). Claude Desktop lets a starting session pick a cheaper model and a lower or equal effort; taking the caller's own stays within what it allows.

Core starts the session as `workspace.create`, `session.create`, `session.set_title` and `session.send` would for the caller's project, host and backend, in that order, through admission (ADR 0037): a new isolated workspace made as one with no `base` is, the session in it, its name, then the message. Core stores the caller as the new session's starting session, and puts the new session in the caller's section, as a fork takes its original's, when it stores the session, so no client lists it without them (R10; FLOW-ORGANIZE-SESSIONS says where its tile sits). The answer comes once the new session has accepted the message: the text names the session by the title its backend announced, and `structuredContent` is `{ session_id, title }`; for a start that went on without the name asked for, the text says why and there is no `title` (R18).

Refusals, each with `isError` true and its reason in words: a `title` or `message` that breaks the rules above; a `permission_mode` the backend does not list; a `permission_mode` that asks less than the caller's (below); a project whose version control gives Ersa no isolated workspaces; and anything Core would refuse the same request from the Interface for, with that refusal's reason. A start that fails part way says which step failed and why, with the backend's own message when the backend failed to start. Until the new session's backend is running, Core removes the session and the workspace it made, as Ersa does for a new session whose backend fails to start (FLOW-NEW-SESSION-R08), since nobody else is there to. Once it is running, the session is the person's like any other (`session.remove` refuses a live one): a name or a first message refused then leaves it, and the answer names it. Where the backend has no tool that messages sessions, nothing reaches the new session by its name, so a name refused does not stop the start: the session gets its message, keeps whatever name its backend gives it, and the answer says why it has not the one asked for. An Antigravity CLI older than 1.6.0 refuses every name (PROTO-ANTIGRAVITY-ACP, Renaming).

Claude Code sets no time limit on a call: it waits as long as the call takes, and cancels one, when its session is interrupted, with an MCP `notifications/cancelled` (PROTO-CLAUDE-CODE-STREAM, `mcp_message`). So `start_session` answers when its start has ended, however long making the workspace and starting the backend take. A cancelled call gets no answer, and Core stops its start where it is, as a failure would: until the new session's backend is running, it removes what it made; once it is, the session is the person's. An interrupt means stop. Antigravity gives a call 180 seconds and then cancels it the same way (PROTO-ANTIGRAVITY-ACP, Tool servers).

A permission mode asks less than another when the backend's adapter ranks it after the other, the adapter ranking its backend's modes from the one that asks most to the one that asks least (PROTO-CLAUDE-CODE-STREAM, Invocation).

### list_sessions

Lists the person's sessions, so that an agent whose backend can't list them can tell which there are. It takes nothing. It gives every session `session.list` gives (PROTO-CORE-API), on every project and backend, in the same order, less the caller's own, the archived ones and those being deleted. Core answers from what it holds, without reading any backend's records again, so a call never waits on a backend; a title given outside Ersa since the last reading is missing until the next.

The answer's text has a line for each session, with its title, project, backend, status and id, or says there are none. `structuredContent` is `{ sessions: [{ session_id, title, project, backend, status }] }`: `title` is absent while the session has none, `project` is the project's name, `backend` is its id and `status` is the session's `state`. The tool is marked `readOnlyHint: true`. The backend asks the person before a call as its own rules say, and Ersa never answers that request itself (FLOW-CO-WORK).

It is listed only to a session whose backend has no tool that lists sessions, which the backend's adapter says.

## Requirements

- ~~**PROTO-HARNESS-TOOLS-R01**~~: retired 2026-12-31, see PROTO-HARNESS-TOOLS-R16 and PROTO-HARNESS-TOOLS-R12.
- **PROTO-HARNESS-TOOLS-R02**: For `start_session`, Core shall create a new isolated workspace in the calling session's project on its host, made as `workspace.create` without a `base` makes one, start a session there with the caller's backend, name it the given `title`, unless its backend refuses the name and R18 has the start go on without it, and send it the given `message` as its first turn.
- **PROTO-HARNESS-TOOLS-R03**: For `start_session`, Core shall start the session with the model PROTO-CORE-API-R104 gives a fork of the calling session; with the calling session's effort as `session.list` reports it when the call arrives, when `backend.list` lists it, and otherwise with none; and with the given `permission_mode`, else the calling session's own when `backend.list` lists it, else the backend's default permission mode.
- **PROTO-HARNESS-TOOLS-R04**: When `start_session` names a `permission_mode` that asks less than the calling session's, taking the calling session's as the backend's default permission mode when `session.list` reports none, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R05**: When `start_session`'s `title`, taken as `session.set_title` takes a title, is empty or 60 characters or longer, or its `message` is empty, or it names a `permission_mode` that `backend.list` does not list for the caller's backend on its host, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R06**: When the calling session's project has no isolated workspaces to give, Core shall refuse `start_session` and start nothing.
- ~~**PROTO-HARNESS-TOOLS-R07**~~: retired 2026-12-31, see PROTO-HARNESS-TOOLS-R17 and PROTO-HARNESS-TOOLS-R18.
- **PROTO-HARNESS-TOOLS-R08**: When the started session has accepted its first message, Core shall answer `start_session` with text naming the session by its title and `structuredContent` `{ session_id, title }`, where `title` is the name its backend announced; R18 says what it answers when its backend gave it no name.
- **PROTO-HARNESS-TOOLS-R09**: When the backend cancels a `start_session` call before Core has answered it, Core shall send no answer, start no further step, and, while the new session's backend is not running, remove the session and the workspace it made for the call; once that backend is running, Core shall leave the session.
- **PROTO-HARNESS-TOOLS-R10**: For `start_session`, Core shall store the calling session as the new session's starting session (`started_by`, PROTO-CORE-API) and put the new session in the calling session's section, or in none when the caller is in none, in the same change that stores the session.
- ~~**PROTO-HARNESS-TOOLS-R11**~~: retired 2026-12-31, see PROTO-HARNESS-TOOLS-R16.
- **PROTO-HARNESS-TOOLS-R12**: For a `tools/list` from a session whose backend's adapter says it has no tool that lists sessions, Core shall list `list_sessions`, marked `readOnlyHint: true`, and to no other session; every tool it lists shall carry the `_meta` the adapter asks for; and a `tools/call` naming a tool not listed to the calling session shall get the error -32602.
- **PROTO-HARNESS-TOOLS-R13**: When an adapter asks for a way in for a backend that starts its tool servers itself, Core shall give the command of a program that carries each line between its input and output and an endpoint of that run's own, unchanged, and ends when either closes; Core shall answer what comes over that endpoint as the run's session, and shall close it, with every connection to it, when the run ends.
- **PROTO-HARNESS-TOOLS-R14**: For `list_sessions`, Core shall answer with every session `session.list` gives but the caller's own, the archived ones and those being deleted, in the same order, each with its id, title, project's name, backend and state, as `structuredContent` and as a line of text.
- **PROTO-HARNESS-TOOLS-R15**: When the backend cancels a call that came over a run's endpoint, or the connection or endpoint that carried it closes, Core shall drop the call where it is and send no answer to it.
- **PROTO-HARNESS-TOOLS-R16**: Core shall serve the harness tools server to every session it starts, resumes or forks, and for a `tools/list` from a session whose backend can rename a session, and from no other, shall list `start_session`, with its input as this brief gives it and a description saying that the title becomes the new session's name. For a backend with a tool of its own that messages sessions, the description shall also say that a message sent to the new session with that tool carries the sender's address for the reply, and that a session started in another permission mode may have messages between the two held for the person's approval, and the answer shall say to message the session by its name; for one whose adapter says it has none, the description shall say instead that neither session can message the other and that the person answers the new one in Ersa, and neither it nor the answer shall name such a tool.
- **PROTO-HARNESS-TOOLS-R17**: `start_session` shall go through admission as the same requests from the Interface would; when admission or a step refuses or fails, but for a name R18 goes on without, Core shall answer with `isError` true, saying in words which step and why, and, when the new session's backend is not running, shall remove the session and the workspace it made for the call; when the name or the first message is refused once the backend runs, Core shall leave the session and name it in the answer.
- **PROTO-HARNESS-TOOLS-R18**: When the new session's backend can't give it the `title` and has no tool of its own that messages sessions, as its adapter says, Core shall send the first message all the same and answer as a start that succeeded, with the reason in the text and no `title` in `structuredContent`; when that message is refused too, the answer shall give the session by its id and not by the title it was refused.

## Out of scope

- Ersa's own tool for messaging sessions.
- Starting a session on another host or in another project.

## Open questions

- How users add their own tools: a directory of tool definitions, a script protocol, or both.
- Rate limits and what happens when a session starts sessions in a loop.
