---
id: PROTO-HARNESS-TOOLS
type: protocol
title: Harness tools server
status: ready
references: [PROTO-AGENT-EVENTS, PROTO-CORE-API]
adrs: [0014, 0037, 0051, 0052]
---

# Harness tools server

## Intent

The MCP tools Ersa exposes to every session's backend. This slice serves one: starting a session in its own isolated workspace. It offers no tool for messaging the person: a session's updates stay in the session (ADR 0052). Later ones are named here so nothing is built beside them: where the backend's own tools don't reach, listing sessions and messaging them, which come with a second backend, since Claude Code's own tools reach other Claude Code sessions; session metadata; user-defined tools the owner adds; and the interface-driving tools for show-me (focus a pane, highlight a control, explain), which require visible per-invocation consent and can never operate permission controls. Permission requests do not go through this server: for Claude Code they arrive over the CLI's control channel (ADR 0014, `FLOW-APPROVE-PERMISSION`).

## Parties

The backend of a session calls; Core serves. For Claude Code the server is declared in `initialize`'s `sdkMcpServers` under the name `ersa`, and the CLI carries its traffic over the stdio control channel as `mcp_message` requests (ADR 0014; PROTO-CLAUDE-CODE-STREAM, Control channel). It needs no socket, port or token, and the calling session is known by construction: Core answers each call as the session whose control channel carried it. A session on a remote host reaches it over the same connection that carries its stdio; which Core serves it there, and so which sessions its tools can reach, follows ARCH-CORE's open question on the remote design.

## Messages

The server speaks MCP. It answers `initialize` in the protocol version the client asks for (`2025-11-25` when it names none), with `capabilities` `{tools: {}}` and `serverInfo` `{name: "ersa", version: <Core's version>}`. It answers `ping` with `{}`, lists its tools for `tools/list`, and runs them for `tools/call`. A method it does not have gets JSON-RPC error -32601, and a `tools/call` naming a tool it does not have gets -32602, as MCP has it, not an `isError` result. Core writes each `tools/call` to the diagnostic log with the calling session's id and the tool's name, never its arguments. Each tool's description says what it does in words an agent acts on; `start_session`'s says that the title becomes the new session's name, by which the backend's own tool for messaging sessions reaches it, that a message sent that way carries the sender's address for the reply, and that a session started in a permission mode other than the caller's may have messages between the two held for the person's approval (FLOW-CO-WORK, Open questions). A tool's answer is MCP tool-result content: text for the agent, plus `structuredContent` where a tool says so. A refusal is a result with `isError` true whose text says why in plain words, for the agent to read and pass on.

### start_session

Starts a session in a new isolated workspace and gives it its first message, as Claude Desktop's sessions start one (`claude-desktop/session-tools-2026-12-04.txt`). Input:

- `title` (string, required): the new session's name, taken as `session.set_title` takes a title (PROTO-CORE-API-R70), then not empty and fewer than 60 characters, as Claude Desktop's title is.
- `message` (string, required, not empty): the new session's first message.
- `permission_mode` (string, optional): an id as `backend.list` lists it for the caller's backend on the caller's host (PROTO-CORE-API); left out, the caller's own (R03).

The new session runs with the caller's model and effort (R03). Claude Desktop lets a starting session pick a cheaper model and a lower or equal effort; taking the caller's own stays within what it allows.

Core starts the session as `workspace.create`, `session.create`, `session.set_title` and `session.send` would for the caller's project, host and backend, in that order, through admission (ADR 0037): a new isolated workspace made as one with no `base` is, the session in it, its name, then the message. Core stores the caller as the new session's starting session, and puts the new session in the caller's section, as a fork takes its original's, when it stores the session, so no client lists it without them (R10; FLOW-ORGANIZE-SESSIONS says where its tile sits). The answer comes once the new session has accepted the message: the text names the session by the title its backend announced, and `structuredContent` is `{ session_id, title }`.

Refusals, each with `isError` true and its reason in words: a `title` or `message` that breaks the rules above; a `permission_mode` the backend does not list; a `permission_mode` that asks less than the caller's (below); a project whose version control gives Ersa no isolated workspaces; and anything Core would refuse the same request from the Interface for, with that refusal's reason. A start that fails part way says which step failed and why, with the backend's own message when the backend failed to start. Until the new session's backend is running, Core removes the session and the workspace it made, as Ersa does for a new session whose backend fails to start (FLOW-NEW-SESSION-R08), since nobody else is there to. Once it is running, the session is the person's like any other (`session.remove` refuses a live one): a first message refused then leaves it, and the answer names it.

The backend sets no time limit on a call: Claude Code waits as long as the call takes, and cancels one, when its session is interrupted, with an MCP `notifications/cancelled` (PROTO-CLAUDE-CODE-STREAM, `mcp_message`). So `start_session` answers when its start has ended, however long making the workspace and starting the backend take. A cancelled call gets no answer, and Core stops its start where it is, as a failure would: until the new session's backend is running, it removes what it made; once it is, the session is the person's. An interrupt means stop.

A permission mode asks less than another when the backend's adapter ranks it after the other, the adapter ranking its backend's modes from the one that asks most to the one that asks least (PROTO-CLAUDE-CODE-STREAM, Invocation).

## Requirements

- **PROTO-HARNESS-TOOLS-R01**: Core shall serve the harness tools server to every session it starts, resumes or forks, and for a `tools/list` shall list `start_session` with its input as this brief gives it and a description saying that the title becomes the new session's name, that a message sent to it with the backend's own tool carries the sender's address for the reply, and that a session started in another permission mode may have messages between the two held for the person's approval.
- **PROTO-HARNESS-TOOLS-R02**: For `start_session`, Core shall create a new isolated workspace in the calling session's project on its host, made as `workspace.create` without a `base` makes one, start a session there with the caller's backend, name it the given `title`, and send it the given `message` as its first turn.
- **PROTO-HARNESS-TOOLS-R03**: For `start_session`, Core shall start the session with the model PROTO-CORE-API-R104 gives a fork of the calling session; with the calling session's effort as `session.list` reports it when the call arrives, when `backend.list` lists it, and otherwise with none; and with the given `permission_mode`, else the calling session's own when `backend.list` lists it, else the backend's default permission mode.
- **PROTO-HARNESS-TOOLS-R04**: When `start_session` names a `permission_mode` that asks less than the calling session's, taking the calling session's as the backend's default permission mode when `session.list` reports none, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R05**: When `start_session`'s `title`, taken as `session.set_title` takes a title, is empty or 60 characters or longer, or its `message` is empty, or it names a `permission_mode` that `backend.list` does not list for the caller's backend on its host, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R06**: When the calling session's project has no isolated workspaces to give, Core shall refuse `start_session` and start nothing.
- **PROTO-HARNESS-TOOLS-R07**: `start_session` shall go through admission as the same requests from the Interface would; when admission or a step refuses or fails, Core shall answer with `isError` true, saying in words which step and why, and, when the new session's backend is not running, shall remove the session and the workspace it made for the call; when the first message is refused once the backend runs, Core shall leave the session and name it in the answer.
- **PROTO-HARNESS-TOOLS-R08**: When the started session has accepted its first message, Core shall answer `start_session` with text naming the session by its title and `structuredContent` `{ session_id, title }`, where `title` is the name its backend announced.
- **PROTO-HARNESS-TOOLS-R09**: When the backend cancels a `start_session` call before Core has answered it, Core shall send no answer, start no further step, and, while the new session's backend is not running, remove the session and the workspace it made for the call; once that backend is running, Core shall leave the session.
- **PROTO-HARNESS-TOOLS-R10**: For `start_session`, Core shall store the calling session as the new session's starting session (`started_by`, PROTO-CORE-API) and put the new session in the calling session's section, or in none when the caller is in none, in the same change that stores the session.

## Out of scope

- Ersa's own tools for listing and messaging sessions: with a second backend.
- Starting a session on another host or in another project.

## Open questions

- Whether every backend can reach an in-process server, or whether a stdio server process remains as the portable form.
- How users add their own tools: a directory of tool definitions, a script protocol, or both.
- Rate limits and what happens when a session starts sessions in a loop.

## Changes

- 2026-12-05: closing FLOW-CO-WORK's open question on showing which session started which, by the owner's answer of 2026-12-05: Core now keeps which session started which, so the rail can nest them (FLOW-ORGANIZE-SESSIONS), and a started session takes its caller's section, as a fork takes its original's, so it sits beneath its caller when the rail groups by section. This is built on top of #851, which builds R02 to R09 as they stand. PROTO-HARNESS-TOOLS-R10 added.
- 2026-12-05: from #850's inbox: Messages says what the server answers beyond its tools, as MCP has it and #850 builds: `initialize` in the client's protocol version with `serverInfo` named `ersa`, `ping`, and JSON-RPC errors -32601 for an unknown method and -32602 for an unknown tool, not an `isError` result, which stays for a tool's own refusals. Each call is logged with the session and the tool's name, never its arguments, since a call can carry the person's words. A cancelled call's answer is dropped where the adapter receives the cancel, which R09's "no answer" already covers. A call the owner may overrule. No requirement IDs changed.
- 2026-12-05: ready for the Orchestration slice (ADR 0051): the server serves `start_session`, as Claude Desktop's sessions start one (`claude-desktop/session-tools-2026-12-04.txt`): a title and a first message, the caller's model and effort, and the caller's permission mode unless given, never a mode that asks less than the caller's; a start that fails before the new session's backend runs is cleaned up by Core, since nobody else is there to; Ersa keeps no record of which session started which. It offers no tool for messaging the person: a session's updates stay in the session (ADR 0052). Listing and messaging sessions wait for a second backend. The open question on whether tool calls show in the calling session's transcript is answered: they are tool calls like any other. A call the backend cancels stops its start, and Core cleans up what it made before the new backend runs (Claude Code waits on a call without limit and cancels with `notifications/cancelled`, #824's recordings). PROTO-HARNESS-TOOLS-R01 to R09 added.
- 2026-12-04: for co-work (ADR 0051): the tools add starting a session; messaging the person and listing and messaging sessions are the backend's own where they have them.
- 2026-12-03: planning pass for #584: Intent follows ADR 0014, which superseded ADR 0012: permission requests come over Claude Code's control channel, not through this server, and the server rides each session's control channel with no socket, token or reverse tunnel. The transport note it replaces is folded into Intent.
- 2026-10-31: permission-prompt tool moved to milestone 0; user-defined tools added; permission controls forbidden; remote tunnel noted.
- 2026-10-31: created as draft.
