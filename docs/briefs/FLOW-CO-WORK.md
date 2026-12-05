---
id: FLOW-CO-WORK
type: flow
title: Hand work to a session and hear back
status: ready
references: [LAY-SHELL, FLOW-APPROVE-PERMISSION, FLOW-SEND-MESSAGE, FLOW-NEW-SESSION, FLOW-READ-TRANSCRIPT, PROTO-HARNESS-TOOLS, PROTO-CORE-API, PROTO-AGENT-EVENTS, PROTO-CLAUDE-CODE-STREAM]
adrs: [0014, 0037, 0051, 0052]
---

# Hand work to a session and hear back

## Intent

The first piece of co-work (ADR 0051). A session hands work to another session that runs in its own isolated workspace, and hears back from it; a session tells the person something, and the message waits in the rail until they read it; and an image a tool shows a session, the person sees too. The person may have no session of their own open: the rail is where co-workers reach them.

**What is Ersa's and what is the backend's.** The backend owns what it owns. For Claude Code, listing and messaging other Claude Code sessions are the CLI's own tools, and its questions are its own, which the shelf already answers (FLOW-APPROVE-PERMISSION); Ersa shows what these tools do and adds nothing beside them. Starting a session in an isolated workspace is Ersa's, because workspaces are Ersa's. Messaging the person is Ersa's too, as Ersa's for a backend without its own tool for it: on the owner's login the CLI offers none (PROTO-CLAUDE-CODE-STREAM, Invocation), so a session reaches the person through Ersa's tool. Whether Ersa withholds its own where a login's CLI does offer one waits on a recording that shows one (Open questions). The harness tools server offers both of Ersa's tools to every session (PROTO-HARNESS-TOOLS). Ersa's own tools for listing and messaging sessions, for a backend without them or across backends, come with the second backend (ARCH-CORE, Milestones): today every session Ersa runs is Claude Code.

**Starting a session from a session.** A session asks Ersa to start another as Claude Desktop's sessions do (`claude-desktop/session-tools-2026-12-04.txt`): with a title, which names the new session and is the name the CLI's own tools address it by, and its first message, the brief; and, if it chooses, a model, an effort and a permission mode, else its own. The new session runs on the starting session's host, in a new isolated workspace of its project made as New session makes one, from the repository's default branch (FLOW-NEW-SESSION), with its backend. Claude Desktop cuts the new worktree from the starting session's own base branch, which for a session New session started is the same branch. A session may not start one in a permission mode that asks less than its own: a session cannot give another more than it has, as Claude Desktop refuses a higher mode. Calling the tool is a tool call like any other, so the backend asks the person's permission for it as its rules say, and the starting session's transcript shows it as a tool card. The new session joins the rail in its project as any session does, and is the person's to open, write to, archive or delete.

**Hearing back.** The two sessions talk with their backend's own tools for messaging sessions, addressing each other by name: the tool's answer gives the starting session the new session's name, and a message it then sends the new one carries its own address, to which the new session replies; the tool's description tells the agent so (PROTO-HARNESS-TOOLS) (the CLI's cross-session messaging, read on 2026-12-04 from https://code.claude.com/docs/en/cross-session-messaging.md). The transcript of the session a message reaches shows it as a message from the session that sent it, with that session's name. Claude Desktop also gives a starting session each end-of-turn report of a session it started, on its own; Ersa does not, since between two Claude Code sessions that would be a second way of doing what the CLI's messaging does.

**A message to the person.** A session's message to the person waits on the session's tile, whose chevron shows that it wants the person, and in its shelf (FLOW-APPROVE-PERMISSION), behind any permission request or question the session is waiting on, since a request holds up the agent's work and a message is there to be read. So a message and a question wait in one place, the shelf, and stay two kinds: a question is the agent's, answered with what it offers; a message is the person's to read, with Reply, which sends the person's words to the session as a message (FLOW-SEND-MESSAGE), and Done. A message is unread until the person chooses Done or Reply for it, makes its session the active one, whose transcript shows it, or archives the session; Ersa keeps which messages are unread across restarts (ADR 0052). Claude Desktop shows a session's word to the person in the session, makes its first sentence the session's status in the sidebar, and lets a session mark itself there as waiting on the person (`claude-desktop/session-tools-2026-12-04.txt`, from its tools' descriptions); Ersa's rail does the same with the tile's chevron, an edge and a glyph, never a filled row (`docs/design/DESIGN.md`).

**Images from tools.** An image a tool returns to a session shows on that tool's card in the transcript as an attached image shows in a message (`docs/design/DESIGN.md`), in both themes; an image a session attaches to its message to the person shows with the message, in the shelf and in the transcript.

## Requirements

Starting a session from a session

- **FLOW-CO-WORK-R01**: When a session starts another through the harness tools server, Ersa shall show the new session in the rail in the starting session's project, as it shows a session the person started, and shall not make it the active session.
- **FLOW-CO-WORK-R02**: When a session's message to another session reaches it, the receiving session's transcript shall show the message as from the sending session, naming it.

Messages to the person

- **FLOW-CO-WORK-R03**: While a session that is not the active one has an unread message to the person and no pending request, its tile shall show the shelf's handle in the accent and say that it has a message, as LAY-SHELL (Needs you) says; with a request pending, the tile names the request.
- **FLOW-CO-WORK-R04**: When the person makes a session the active one, and while it is the active one, Ersa shall mark every message to the person from that session read, those that arrive while it is active included.
- **FLOW-CO-WORK-R05**: The transcript shall show a session's message to the person where it came in the session, as the agent's words with the message's images, not as a tool card.
- **FLOW-CO-WORK-R07**: When the person archives a session, Ersa shall mark every message to the person from that session read, so none comes back when the session is unarchived.

Images from tools

- **FLOW-CO-WORK-R06**: When a tool's result carries an image, the tool's card in the transcript shall show it as an attached image shows in a message, at most `size-attachment-image` either way and keeping its proportions, in both themes.

## Out of scope

- A live view of a co-worker's screen (ADR 0051).
- Giving a starting session the end-of-turn reports of the sessions it started, on its own (Hearing back).
- Ersa's own tools for listing and messaging sessions, until a second backend.

## Open questions

- How a message between two sessions in different permission modes reaches them. The CLI holds it for the person's approval instead of delivering it, and tells the sender, while the receiver starts no turn (PROTO-CLAUDE-CODE-STREAM, `user`: 2.1.330 fixtures `08-pair-held-message-a` and `-b`, a session in `bypassPermissions` to one in `default`); approving or letting one expire is not recorded, and Ersa shows nothing of a held message yet. So a session started in a mode other than its starting session's may not hear back, which `start_session`'s description tells the agent (PROTO-HARNESS-TOOLS).
- Video a tool returns (PRD-ERSA-R20): no recording shows one.
- Whether Ersa offers `message_person` to a session whose backend offers its own tool for messaging the person, and how that tool's messages show. No recording shows the CLI's tool present.
- Which engine and project the first co-worker test runs on (PRD-ERSA, Open questions): the owner's, when the test is planned.
- Whether Ersa should show which session started which, as Claude Desktop's sidebar nests them. It needs Ersa to keep who started a session, which nothing else needs yet.

## Changes

- 2026-12-04: created ready for the Orchestration slice (ADR 0051), from Claude Desktop's session tools (`claude-desktop/session-tools-2026-12-04.txt`) and the CLI's cross-session messaging page, both read on 2026-12-04. Calls made here: a message to the person is Ersa's tool, since Claude Code offers none on the owner's login (#823); a message to the person and a question wait in one place, the shelf, as two kinds, the message behind the agent's requests (PRD-ERSA's open question); a message is unread until Done, Reply, opening its session or archiving it, and Core keeps which are unread (ADR 0052); a started session runs from the default branch in the starting session's project, host and backend, never asking less than it; the starting session hears back through the backend's own messaging, not through reports Ersa relays, and Ersa does not nest started sessions. FLOW-CO-WORK-R01 to R07 added.
