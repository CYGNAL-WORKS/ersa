---
id: PROTO-HARNESS-TOOLS
type: protocol
title: Harness tools server
status: ready
references: [PROTO-AGENT-EVENTS, PROTO-CORE-API]
adrs: [0014, 0037, 0051]
---

# Harness tools server

## Intent

The MCP tools Ersa exposes to every session's backend. This slice serves one: starting a session in its own isolated workspace. Later ones are named here so nothing is built beside them: where the backend's own tools don't reach, listing sessions and messaging them and the person, which come with a second backend, since Claude Code's own tools reach the person and other Claude Code sessions; session metadata; user-defined tools the owner adds; and the interface-driving tools for show-me (focus a pane, highlight a control, explain), which require visible per-invocation consent and can never operate permission controls. Permission requests do not go through this server: for Claude Code they arrive over the CLI's control channel (ADR 0014, `FLOW-APPROVE-PERMISSION`).

## Parties

The backend of a session calls; Core serves. For Claude Code the server is declared in `initialize`'s `sdkMcpServers` under the name `ersa`, and the CLI carries its traffic over the stdio control channel as `mcp_message` requests (ADR 0014; PROTO-CLAUDE-CODE-STREAM, Control channel). It needs no socket, port or token, and the calling session is known by construction: Core answers each call as the session whose control channel carried it. A session on a remote host reaches it over the same connection that carries its stdio; which Core serves it there, and so which sessions its tools can reach, follows ARCH-CORE's open question on the remote design.

## Messages

The server speaks MCP: it answers `initialize`, lists its tools for `tools/list`, and runs them for `tools/call`. Each tool's description says what it does in words an agent acts on; `start_session`'s says that the title becomes the new session's name, by which the backend's own tool for messaging sessions reaches it, and that a message sent that way carries the sender's address for the reply. A tool's answer is MCP tool-result content: text for the agent, plus `structuredContent` where a tool says so. A refusal is a result with `isError` true whose text says why in plain words, for the agent to read and pass on.

### start_session

Starts a session in a new isolated workspace and gives it its first message, as Claude Desktop's sessions start one (`claude-desktop/session-tools-2026-12-04.txt`). Input:

- `title` (string, required): the new session's name, one line, 1 to 60 characters after trimming.
- `message` (string, required, not empty): the new session's first message.
- `model`, `effort`, `permission_mode` (strings, optional): ids as `backend.list` lists them for the caller's backend on the caller's host (PROTO-CORE-API). Each one left out is the caller's own, as `session.list` reports it.

Core starts the session as `workspace.create`, `session.create`, `session.set_title` and `session.send` would for the caller's project, host and backend, in that order, through admission (ADR 0037): a new isolated workspace made as one with no `base` is, the session in it, its name, then the message. The answer comes once the new session has accepted the message: the text names the session by the title its backend announced, and `structuredContent` is `{ session_id, title }`.

Refusals, each with `isError` true and its reason in words: a `title` or `message` that breaks the rules above; a `model`, `effort` or `permission_mode` the backend does not list; a `permission_mode` that asks less than the caller's (below); a project whose version control gives Ersa no isolated workspaces; and anything Core would refuse the same request from the Interface for, with that refusal's reason. A start that fails part way says which step failed and why, with the backend's own message when the backend failed to start, and Core removes the session and the workspace it made for it, as Ersa does for a new session whose backend fails to start (FLOW-NEW-SESSION-R08): nobody else is there to.

A permission mode asks less than another when the backend's adapter ranks it after the other, the adapter ranking its backend's modes from the one that asks most to the one that asks least (PROTO-CLAUDE-CODE-STREAM, Invocation).

## Requirements

- **PROTO-HARNESS-TOOLS-R01**: Core shall serve the harness tools server to every session it starts, resumes or forks, and for a `tools/list` shall list `start_session` with its input as this brief gives it.
- **PROTO-HARNESS-TOOLS-R02**: For `start_session`, Core shall create a new isolated workspace in the calling session's project on its host, made as `workspace.create` without a `base` makes one, start a session there with the caller's backend, name it the given `title`, and send it the given `message` as its first turn.
- **PROTO-HARNESS-TOOLS-R03**: For `start_session`, Core shall start the session with the given `model`, `effort` and `permission_mode`, and with the calling session's own for each one left out, as `session.list` reports them when the call arrives.
- **PROTO-HARNESS-TOOLS-R04**: When `start_session` names a `permission_mode` that asks less than the calling session's, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R05**: When `start_session`'s `title` is empty or longer than 60 characters after trimming, or holds a line break, or its `message` is empty, or it names a `model`, `effort` or `permission_mode` that `backend.list` does not list for the caller's backend on its host, Core shall refuse the call and start nothing.
- **PROTO-HARNESS-TOOLS-R06**: When the calling session's project has no isolated workspaces to give, Core shall refuse `start_session` and start nothing.
- **PROTO-HARNESS-TOOLS-R07**: `start_session` shall go through admission as the same requests from the Interface would, and when admission or a step refuses or fails, Core shall answer with `isError` true, saying in words which step and why, and shall remove the session and the workspace it made for the call.
- **PROTO-HARNESS-TOOLS-R08**: When the started session has accepted its first message, Core shall answer `start_session` with text naming the session by its title and `structuredContent` `{ session_id, title }`, where `title` is the name its backend announced.

## Out of scope

- Ersa's own tools for listing and messaging sessions and the person: with a second backend.
- Starting a session on another host or in another project.

## Open questions

- Whether every backend can reach an in-process server, or whether a stdio server process remains as the portable form.
- How users add their own tools: a directory of tool definitions, a script protocol, or both.
- Rate limits and what happens when a session starts sessions in a loop.
- How long the backend waits for a tool's answer, and so whether `start_session` must answer before the new session has accepted its message when making the workspace or starting the backend takes long: #824 records the CLI's wait.

## Changes

- 2026-12-04: ready for the Orchestration slice (ADR 0051): the server serves `start_session`, as Claude Desktop's sessions start one (`claude-desktop/session-tools-2026-12-04.txt`): a title and a first message, the caller's model, effort and permission mode unless given, never a mode that asks less than the caller's; a start that fails is cleaned up by Core, since nobody else is there to; Ersa keeps no record of which session started which. Listing and messaging sessions and the person wait for a second backend. The open question on whether tool calls show in the calling session's transcript is answered: they are tool calls like any other. PROTO-HARNESS-TOOLS-R01 to R08 added.
- 2026-12-04: for co-work (ADR 0051): the tools add starting a session; messaging the person and listing and messaging sessions are the backend's own where they have them.
- 2026-12-03: planning pass for #584: Intent follows ADR 0014, which superseded ADR 0012: permission requests come over Claude Code's control channel, not through this server, and the server rides each session's control channel with no socket, token or reverse tunnel. The transport note it replaces is folded into Intent.
- 2026-10-31: permission-prompt tool moved to milestone 0; user-defined tools added; permission controls forbidden; remote tunnel noted.
- 2026-10-31: created as draft.
