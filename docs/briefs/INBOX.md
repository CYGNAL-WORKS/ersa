# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open




- [ ] 2026-12-05 PROTO-CLAUDE-CODE-STREAM: `mcp_message` (CLI to host) says the CLI sends the server's `initialize`, `notifications/initialized` and `tools/list` before it answers the host's `initialize`; fixture 2.1.330/09 shows only the MCP `initialize` before that answer (2033 ms, answer at 2065), the other two after it (2110, 2134), and in fixture 11 the first user message went out before both. #850's adapter answers `mcp_message` whenever it arrives, during the handshake and after `start` returns, and its tests play the recorded order.
- [ ] 2026-12-05 PROTO-HARNESS-TOOLS: Messages says the server answers `initialize`, `tools/list` and `tools/call` and no more. #850's server also answers `ping` with `{}`; answers `initialize` in the `protocolVersion` the client asked for (`2025-11-25` when none), with `capabilities: {tools: {}}` and `serverInfo: {name: "ersa", version: <Core's version>}`; answers a `tools/call` of a tool it does not have with JSON-RPC error -32602 and a method it does not have with -32601, as MCP has it, rather than an `isError` result; and logs each `tools/call` at info with the session's id and the tool's name, never its arguments. Until #851, `start_session` answers `isError` saying it is not available yet, as the issue asks.
