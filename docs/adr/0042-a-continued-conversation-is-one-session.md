# 0042: A conversation the backend continued under a new record is one session, where the backend's own apps show it as one

- Status: accepted
- Date: 2026-12-03
- Supersedes: 0045
- Amended by: 0052 (the person's arrangement of a session also holds which of its messages to the person are unread)
- Related briefs: FLOW-RESUME-SESSION, PROTO-CORE-API, PROTO-CLAUDE-CODE-STREAM, FLOW-ARCHIVE-DELETE-SESSION, FLOW-ORGANIZE-SESSIONS, FLOW-CLEAN-UP, ARCH-CORE, LAY-SHELL

## Context

ADR 0045, restating ADR 0041 and ADR 0044, has Ersa list only its own sessions and offer a backend's other conversations on the Resume list, one row for each session record. On the day ADR 0041 was accepted the owner saw what that means for a conversation spread over several records, which had shown as four tiles with one title, and decided: "A 'continued' conversation should not be several records... if it only shows up as one session in Claude Desktop, it should only show up as one session in Ersa" (2026-11-28). This record was proposed that day, and four planning passes (#767, #783, #788 and this one) read the recordings made for it.

- **The condition is met.** Claude Desktop shows the owner's four records as one session, by his word of 2026-11-29 (`claude-desktop/continued-session-2026-11-29.txt`).
- **Claude Desktop keeps a conversation together in its own store**, not by anything in the records (`claude-desktop/sessions-from-program-files-2026-12-02.txt`, read from its program files on the owner's word). Each of its sessions remembers every record it stood on and moves to a new one when a rewind, an edit of a message, `/clear` or a resume the CLI can't find gives the conversation a new record. Its Fork copies the original's record file byte for byte, so a fork carries every mark its original held.
- **The records still show a shape** that only a continued record has, for every case recorded: a record the CLI started to carry a compacted conversation on begins with marks stamped with its own id, which neither a fork made in Claude Desktop, a task it starts from a conversation, nor a fork made with Ersa's command line has. What the marks are, and the recordings, are in PROTO-CLAUDE-CODE-STREAM (Session record).
- **Not recorded:** what the CLI writes for a continuation by `/clear`, by a resume it can't find, or by a rewind of a conversation never compacted; a fork made in a terminal with the flags Claude Desktop's rewind uses; and what Claude Desktop shows of a conversation from before its newest record, or deletes with it. The owner's own records were deleted on 2026-12-02.

## Options considered

1. **One row for each record** (ADR 0045 as it stood): what the CLI's own list is documented to do. One conversation can be several rows, which the owner found confusing and Claude Desktop does not show.
2. **Join records by title.** Two different conversations can share a title, and a title can change. Joining them would hide one conversation behind another.
3. **Join every record that repeats another's entries**, or names another as the one that first wrote them. A fork made on purpose leaves the same marks, so its original would vanish behind it.
4. **Wait for recordings before writing any rule** (this record as proposed). They are made, and they answer as far as they can.
5. **Join records by the one mark that names an earlier record.** A fork made in Claude Desktop copies that mark, so the fork would be folded into its original.
6. **Join a record to the earlier ones only when it has the shape only a continued record has.** It joins the owner's four records and keeps every recorded fork apart, Claude Desktop's included. It misses continuations that leave no such shape, and would join a fork made in a terminal with Claude Desktop's rewind flags.
7. **Read Claude Desktop's own store** and join what it joins. Exact for conversations made there, but it reads another app's private files, which are not the backend's and may change with any update, and says nothing of the CLI's conversations or another tool's.

## Decision

Option 6, the owner's choice of 2026-12-03 ("Whatever you think is best... just keep in mind that a lot of this is adapter specific"); his note decides where the rule is written. ADR 0045's decision otherwise stands, restated here so this record is whole.

**One conversation, one session.** A backend can carry a conversation on under a new session record and leave the earlier record where it was. Ersa shows such a conversation as one session: one row on the Resume list and one tile for a session Ersa holds, on the conversation's current record, the newest one that carries it on. Which records are one conversation is the backend's to say and its adapter's to read from the records, never from a title, and a fork a person made on purpose stays a session of its own beside its original. Core knows only what the adapter reports: with each record it lists, the earlier records of its conversation. How a backend's records show that one carries another on is written in that backend's protocol brief alone; a backend whose records never carry one another on reports none, and each record is its own conversation. A session Ersa holds moves to its conversation's current record when the backend carried the conversation on elsewhere, keeping its place, its workspace and the person's arrangement of it.

**Ersa lists only its own sessions.** Ersa has a session for a conversation it started, one it forked, and one the person resumed from the backend's own list. A conversation a backend holds for the folders of the person's projects that Ersa has no session for is a backend-only session. Ersa shows backend-only sessions in one place only: the Resume list, which the person opens with the command Resume a session, and which is the backend's own list for those folders, one row for each conversation, with what the backend's own list hides left out. Choosing one makes it a session like any other, in the workspace whose folder it ran in; nothing is copied, and the backend's own tools still find it. Only Ersa's sessions use a workspace, hold back its removal, or are counted anywhere.

Resume a session is a command, and commands live in Ersa's menus: in the title bar's once Ersa has one, and until then in the arrange menu, beside the others that wait for it. No control is added to the new-session screen for it.

What a person reads is Resume. Nothing Ersa shows calls a session outside Ersa or speaks of importing it or bringing it in. Inside the briefs, what Ersa does when the person picks one is called bringing it in, and the protocol's names for the two requests keep the words they were given.

A session's history is the backend's own session record, read through the adapter, and details only the live stream carries are shown and not stored; Core's operational records go to an app log; Ersa sessions are ordinary backend sessions, launched the way the vendor's own IDE integration launches them (for Claude Code, the user's settings load, `CLAUDE_CODE_ENTRYPOINT` is `ersa`, and inherited Claude variables are cleared); Ersa's own sessions can be resumed elsewhere by id; retention is the backend's, except that the user's Delete deletes the record. The title and the history stay the backend's.

Per session, Core stores what finds it again; the user's arrangement of it (whether it is pinned, its section, whether it is archived, whether it is unseen); and the model, effort and permission mode Core last asked the backend for, each with the time it asked. Core stores the user's sections. The rail's grouping, sort, filter and collapsed groups are user settings in Core. Core stores nothing about a backend-only session.

Core reports the backend's own values: its list of models, a live session's model and permission mode from the stream, and a session's last activity from its record. For a session's model, effort and permission mode, the record's value wins once the record shows a turn that began after Core's request; until then the request stands. What Core reports is also what a relaunch passes.

A workspace stays Ersa's, outside the harness rule: Ersa makes one for every backend it drives, including a backend with no worktree of its own, though a CLI may offer one.

## Consequences

- The context and consequences of ADR 0041, ADR 0044 and ADR 0045 still hold, apart from what they say of a conversation under several records, which is no longer several rows.
- The owner's four records are one row on the Resume list, and one tile once he resumes it. A session Ersa holds follows its conversation when Claude Desktop carries it on, so it shows where the conversation stands, not a history that stopped.
- What option 6 knowingly misses: a continuation that leaves no such shape (`/clear`, a resume the CLI can't find, perhaps a rewind of a conversation never compacted) stays a row of its own, as every record was before; and a fork made with the CLI's own fork, as Claude Desktop's rewind makes one, may carry the shape and be taken for a continuation. That fork is rare: typed in a terminal with those flags, or made by Ersa from a conversation Claude Desktop compacted, where Ersa then holds both sessions and so moves neither. Its original is then offered on its own no longer once the fork was used after it. Both are acceptable: the first is the behavior before this record and loses nothing, and in the second both conversations stay in the backend's own tools. No record is hidden behind one that was last active before it, so newer work is never hidden.
- A conversation used in Ersa and in Claude Desktop at once can strand turns: when Claude Desktop rewinds it while Ersa has written to the record since, and is then used again, Ersa's session moves to Claude Desktop's newer record and the turns Ersa wrote stay in the record before it, which is no longer offered. Claude Desktop's own session leaves that record behind the same way, and its turns stay in the backend's own tools.
- Claude Desktop's list of records none of its sessions holds is one row per record, so a conversation no one has opened there since it went on is several rows in it. Ersa shows one, as the owner asked for one row wherever Ersa offers the conversation.
- A session's history is still one record's: its current record's, which begins where the backend carried the conversation on, as the backend itself resumes it. Earlier records stay the backend's, and Delete deletes the current record alone, so after a delete the conversation is offered again as it stood in the record before (FLOW-RESUME-SESSION and FLOW-ARCHIVE-DELETE-SESSION say each). Deleting every record is the owner's open question: it cannot be undone, and would take with it a record the rule joined by mistake.
- The rule rests on marks in a record format the vendor calls internal. A CLI that stops writing them, or changes their shape, gives back one row for each record, which loses nothing.
- Option 7 stays available if people find continuations Ersa misses: it would be a second way for the Claude Code adapter to report a conversation's earlier records, and changes nothing outside it.
- Revisit if a recording shows a fork made on purpose with the shape, if Claude Desktop is seen to show such records as several sessions, or if people look for an earlier record in Ersa and cannot find it.
