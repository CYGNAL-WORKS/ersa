---
id: FLOW-CO-WORK
type: flow
title: Hand work to a session and hear back
status: ready
references: [LAY-SHELL, FLOW-ORGANIZE-SESSIONS, FLOW-APPROVE-PERMISSION, FLOW-NEW-SESSION, FLOW-READ-TRANSCRIPT, PROTO-HARNESS-TOOLS, PROTO-CORE-API, PROTO-AGENT-EVENTS, PROTO-CLAUDE-CODE-STREAM]
adrs: [0014, 0037, 0051, 0052, 0062]
---

# Hand work to a session and hear back

## Intent

The first piece of co-work (ADR 0051). A session hands work to another session that runs in its own isolated workspace, and hears back from it; and an image a tool shows a session, the person sees too. The person starts sessions, works with them, and reads each one's updates in it (ADR 0052): a session another started is a session in the rail like any other, and the rail's marks (LAY-SHELL: Needs you, Unseen) say when one wants them. Nothing reaches the person through a channel of its own.

**What is Ersa's and what is the backend's.** The backend owns what it owns. For Claude Code, listing and messaging other Claude Code sessions are the CLI's own tools (read on 2026-12-04 from https://code.claude.com/docs/en/cross-session-messaging.md; PROTO-CLAUDE-CODE-STREAM, `user`), and so are its questions, which the shelf already answers (FLOW-APPROVE-PERMISSION); Ersa shows what these tools do and adds nothing beside them. Starting a session in an isolated workspace is Ersa's, because workspaces are Ersa's: the harness tools server offers it to every session whose backend can name the session it starts (PROTO-HARNESS-TOOLS-R16), which is Claude Code's and Antigravity's. Antigravity's agent has no tool that lists the person's sessions, so Ersa offers it one of its own, `list_sessions`, which gives sessions of every backend. Ersa's own tool for messages across backends comes next (ARCH-CORE, Milestones).

**Starting a session from a session.** A session asks Ersa to start another as Claude Desktop's sessions do (`claude-desktop/session-tools-2026-12-04.txt`): with a title, which names the new session and is the name the CLI's own tools address it by, and its first message, the brief; and, if it chooses, a permission mode, else its own; it runs with its starting session's model and effort, where Claude Desktop lets a starting session pick a cheaper model and a lower or equal effort. The new session runs on the starting session's host, in a new isolated workspace of its project made as New session makes one, from the repository's default branch (FLOW-NEW-SESSION), with its backend. Claude Desktop cuts the new worktree from the starting session's own base branch, which for a session New session started is the same branch. A session may not start one in a permission mode that asks less than its own: a session cannot give another more than it has, as Claude Desktop refuses a higher mode. Calling the tool is a tool call like any other, so the backend asks the person's permission for it as its rules say, and the starting session's transcript shows it as a tool card. The new session joins the rail in its project as any session does, and is the person's to open, write to, archive or delete.

**Which session started which.** Ersa keeps which session started a session, its starting session, as Claude Desktop's details name it (PROTO-HARNESS-TOOLS-R10). The rail shows a started session's tile, a tile like any other, beneath its starting session's tile, and the person can detach it, which makes it a session of its own, as Claude Desktop's sidebar does (`claude-desktop/sidebar-nesting-2026-12-05.txt`); where the tile sits, and how that sits with the rail's grouping, pins, sections and filter, is FLOW-ORGANIZE-SESSIONS's. FLOW-CO-WORK-R01's "as it shows a session the person started" is about the tile and its not becoming active; its place is FLOW-ORGANIZE-SESSIONS-R40's.

**Hearing back.** The two sessions talk with their backend's own tools for messaging sessions: the tool's answer gives the starting session the new session's name, and a message it then sends the new one carries its own address, to which the new session replies; the tool's description tells the agent so (PROTO-HARNESS-TOOLS). Antigravity has no such tool, so an Antigravity session and one it started don't talk: the person reads the new one and answers it, and the tool's description tells the agent that. A message arrives in the receiving session as Claude Code delivers it (PROTO-CLAUDE-CODE-STREAM, `user`), and that session's transcript shows it as from the session that sent it, with that session's name. As in Claude Desktop, which labels such a message with a link back to its sender (`claude-desktop/session-tools-2026-12-04.txt`), the person can go from it to the session that sent it, when Core knows which of its sessions that is (R04). Claude Desktop also gives a starting session each end-of-turn report of a session it started, on its own; Ersa does not, since between two Claude Code sessions that would be a second way of doing what the CLI's messaging does.

**Images from tools.** An image a tool returns to a session shows on that tool's card in the transcript as an attached image shows in a message (`docs/design/DESIGN.md`), in both themes.

## Requirements

- **FLOW-CO-WORK-R01**: When a session starts another through the harness tools server, Ersa shall show the new session in the rail in the starting session's project, as it shows a session the person started, and shall not make it the active session.
- **FLOW-CO-WORK-R02**: When a session's message to another session reaches it, the receiving session's transcript shall show the message as from the sending session, naming it.
- **FLOW-CO-WORK-R03**: When a tool's result carries an image, the tool's card in the transcript shall show it as an attached image shows in a message, at most `size-attachment-image` either way and keeping its proportions, in both themes.
- **FLOW-CO-WORK-R04**: When a message from another session names one of Ersa's sessions that the window lists (PROTO-AGENT-EVENTS-R29), choosing the message's header shall open that session; otherwise the header shall say who sent the message and open nothing.

## Out of scope

- A live view of a co-worker's screen (ADR 0051).
- A channel of its own for a session to message the person, and notifying a person who is away (ADR 0052).
- Giving a starting session the end-of-turn reports of the sessions it started, on its own (Hearing back).
- Ersa's own tool for messaging sessions.

## Open questions

- How a message between two sessions in different permission modes reaches them. The CLI holds it for the person's approval instead of delivering it, and tells the sender, while the receiver starts no turn (PROTO-CLAUDE-CODE-STREAM, `user`: 2.1.330 fixtures `08-pair-held-message-a` and `-b`, a session in `bypassPermissions` to one in `default`); approving or letting one expire is not recorded, and Ersa shows nothing of a held message yet. So a session started in a mode other than its starting session's may not hear back, which `start_session`'s description tells the agent (PROTO-HARNESS-TOOLS).
- Video a tool returns (PRD-ERSA-R21): no recording shows one.
- Which engine and project the first co-worker test runs on (PRD-ERSA, Open questions): the owner's, when the test is planned.
