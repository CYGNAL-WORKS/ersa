---
id: PROTO-ANTIGRAVITY-ACP
type: protocol
title: Antigravity over the Agent Client Protocol
status: draft
references: [PROTO-AGENT-EVENTS, PROTO-HARNESS-TOOLS]
adrs: [0004, 0031, 0042, 0047, 0053]
---

# Antigravity over the Agent Client Protocol

## Intent

How the Antigravity adapter drives the person's own Antigravity CLI through its Agent Client Protocol server and maps what it sends onto `PROTO-AGENT-EVENTS` (ADR 0053). The aim is parity with Claude Code: everything a person does with a Claude Code session in Ersa, they do the same way with an Antigravity one. Covers: starting the server on a transport, one process per session, and the opening exchange; telling that the CLI is signed out and starting its own sign-in; starting, resuming and forking a session; a message with images, and a message during a turn; a permission request reaching the shelf and its answer going back; a question to the person; interrupting a turn; the model, reasoning level and mode of a running session; listing a folder's sessions and reading one's history, both by asking the server, since the session record is the backend's (ADR 0042); usage for the context ring; and the CLI versions Ersa is tested on. The brief is written from recordings of the real CLI. Until they exist, what the vendor's pages say is below, what research runs of 2026-12-15 showed is in `docs/reference/lessons/antigravity.md`, and each open question is answered from a recording.

What the vendor's pages say, read on 2026-12-15 from https://antigravity.google/docs/cli/acp.md, https://antigravity.google/docs/ide/extensions/acp and https://antigravity.google/docs/cli/reference: the server speaks protocol version 1 over stdio; it loads, resumes, lists, forks and closes sessions, and resuming reopens a conversation without replaying its history; a session's model, reasoning level and mode can be set, the modes being default, accept edits, auto and plan; a prompt can carry images; a permission request pauses the turn until it is allowed or denied; a prompt sent while a turn runs steers that turn; canceling abandons pending permission requests; without a sign-in a request fails with "Authentication required"; and the CLI's sign-in status command exits 0 when signed in and 1 otherwise.

## Open questions

- Which messages carry assistant text, reasoning, tool calls with their inputs and results, and the end of a turn, and which id on them joins a session's history to its live stream.
- What a permission request carries and which answers the server accepts: allowing once, allowing from now on, denying with a message, and changing the tool's input.
- Whether the agent can ask the person a question, and how the answer returns.
- Whether loading a session replays its whole history, and whether a session's title, last message and time can be read without replaying it, since Ersa asks for every session it lists.
- Whether the session list matches a folder by its exact path form.
- Whether a session can be renamed and deleted through the server. The vendor's pages name neither.
- Which file writes and commands ask in each mode, since a write inside the session's folder did not ask in the default mode in a research run.
- Whether cost or a usage window is reported, beside the context reading and token counts.
- How files and folders go with a message, and which image types and sizes the server accepts.
- Whether the client can hand the server tool servers when a session starts, and so how Ersa's harness tools reach an Antigravity session (PROTO-HARNESS-TOOLS's open question on a backend without an in-process channel).
- Whether Antigravity has tools of its own for listing and messaging its other sessions, or Ersa supplies both.
- How the adapter tells that a session is open in another program.
- Whether Antigravity trusts a folder in a way a person must answer before a session starts there.
- What the server sends when a rate limit is reached.
- Which variables the process must be given, and which inherited ones it must not see.
- How the CLI's sign-in is started so that the person finishes it in their browser, and what the server sends when it ends.
- What a version mismatch looks like: the protocol's version stays 1 while methods are added, so which CLI version is the floor.

## Changes

- 2026-12-15: created (ADR 0053), from the owner's request of 2026-12-15 for an Antigravity backend at parity with Claude Code, with the Agent Client Protocol server chosen over headless print mode after both were run on the real CLI.
