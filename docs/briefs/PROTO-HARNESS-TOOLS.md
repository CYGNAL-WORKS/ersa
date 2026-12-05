---
id: PROTO-HARNESS-TOOLS
type: protocol
title: Harness tools server
status: draft
references: [PROTO-AGENT-EVENTS]
adrs: [0014]
---

# Harness tools server

## Intent

The MCP tools Ersa exposes to every session's backend: start a session in its own isolated workspace; and where the backend's own tools don't reach, message the person, list sessions and their states and send a message to another session (Claude Code's own reach the person and other Claude Code sessions), read session metadata, user-defined tools the owner adds, and the interface-driving tools for show-me (focus a pane, highlight a control, explain). Interface-driving tools require visible per-invocation consent and can never operate permission controls. Permission requests do not go through this server: for Claude Code they arrive over the CLI's control channel (ADR 0014, `FLOW-APPROVE-PERMISSION`).

For Claude Code the server is declared in `initialize`'s `sdkMcpServers`, and the CLI routes its traffic over the stdio control channel as `mcp_message` requests (ADR 0014). It needs no socket, port or token, the calling session is known by construction, and a session on a remote host reaches it over the same connection that carries its stdio; which Core serves it there, and so which sessions its tools can reach, follows ARCH-CORE's open question on the remote design.

## Open questions

- Whether every backend can reach an in-process server, or whether a stdio server process remains as the portable form.
- How users add their own tools: a directory of tool definitions, a script protocol, or both.
- Whether tool calls appear in the calling session's transcript.
- Rate limits and what happens when a session floods another with messages.

## Changes

- 2026-12-04: for co-work (ADR 0051): the tools add starting a session; messaging the person and listing and messaging sessions are the backend's own where it has them.
- 2026-12-03: planning pass for #584: Intent follows ADR 0014, which superseded ADR 0012: permission requests come over Claude Code's control channel, not through this server, and the server rides each session's control channel with no socket, token or reverse tunnel. The transport note it replaces is folded into Intent.
- 2026-10-31: permission-prompt tool moved to milestone 0; user-defined tools added; permission controls forbidden; remote tunnel noted.
- 2026-10-31: created as draft.
