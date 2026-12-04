# 0045: Ersa lists only its own sessions, and a backend's other sessions are reached through Resume, a command in Ersa's menus

- Status: superseded by 0042
- Date: 2026-11-29
- Supersedes: 0044
- Related briefs: FLOW-RESUME-SESSION, PROTO-CORE-API, PROTO-CLAUDE-CODE-STREAM, FLOW-ORGANIZE-SESSIONS, FLOW-ARCHIVE-DELETE-SESSION, FLOW-CLEAN-UP, ARCH-CORE, LAY-SHELL

## Context

ADR 0041 decided, on the owner's word of 2026-11-28, that Ersa lists only its own sessions and that the backend's own resume is the way in to everything else: "Ersa should only list its own sessions. We have an entry point into everything else by using the 'resume' feature as part of the CLI. With that we can take a session started in Claude and 'resume' it in Ersa." The briefs then gave that way in a place and a name of Ersa's own: a third tab of the sessions page, called Outside Ersa, whose rows the person "brought in".

ADR 0044 recorded what came next. Shown that, the owner overruled it on 2026-11-29: "For importing, that's not how I want it to work "outside ersa" sounds very odd. It should just be a resume feature. You hit resume, like you do in CLaude Desktop or VS Code and then you can pick from all sessions as it normally works (same with Claude CLI)".

What the vendor's tools do, from their documentation, read and not observed: Claude Desktop keeps its own list of sessions, and its `/resume`, typed where a message is written, lists the sessions started from the CLI on the computer for the person to choose from and continues the chosen one, not a copy (`claude-desktop/resume-cli-session-2026-11-28.txt`). The VS Code extension has a Session history button at the top of its panel; choosing a conversation there resumes it (`claude-code-vscode/session-history-2026-11-28.txt`). The CLI has `claude --resume` and `/resume`, which open a list of a folder's sessions (`claude-code/session-picker-2026-11-28.txt`). Each names the act resuming.

ADR 0044 then put Resume on the new-session screen, as a control beneath the session controls, reasoning that Ersa's composer has no commands of its own and so has nowhere to type one. Told that, the owner answered the same day: "We *will* have a commands menu though, eventually we'll have a file, edit, etc. menu in the title bar. That's where a bunch of stuff will live... so don't worry too mucha bvout working around it". The title bar is not built and has no brief. Settings already waits for it in the arrange menu beside New session, by his direction of 2026-11-21, with Developer pane's opener beside it by a planning call (LAY-SHELL, FLOW-READ-RAW-LOG).

## Options considered

1. **Keep the Outside Ersa tab** (ADR 0041's consequence): the list sits beside the lists of Ersa's own sessions. Its name is Ersa's invention, it reads as importing, and the owner rejected it.
2. **A Resume control on the new-session screen** (ADR 0044): a control invented for want of a place for commands, on a screen the owner designed to hold the composer alone.
3. **A Resume command in Ersa's menus**: each of the vendor's tools offers a list to resume from, typed for in Claude Desktop and the CLI and behind a button in the VS Code extension; none is recorded with a control that reads Resume, and the word is the one they share for the act. Ersa's commands are to live in a title-bar menu; until it exists, the arrange menu holds the ones that wait for it.
4. **Type `/resume` in the composer**, as in Claude Desktop: the closest copy. Ersa's composer has no commands of its own, and a typed command is invisible to someone who has not used the CLI.

## Decision

Option 3 (owner's decisions, 2026-11-29), and ADR 0044's decision otherwise stands, restated here so this record is whole.

Ersa has a session for a conversation it started, one it forked, and one the person resumed from the backend's own list. A conversation a backend holds for the folders of the person's projects that Ersa has no session for is a backend-only session. Ersa shows backend-only sessions in one place only: the Resume list, which the person opens with the command Resume a session, and which is the backend's own list for those folders with what the backend's own list hides left out. Choosing one makes it a session like any other, in the workspace whose folder it ran in; nothing is copied, and the backend's own tools still find it. Only Ersa's sessions use a workspace, hold back its removal, or are counted anywhere.

Resume a session is a command, and commands live in Ersa's menus: in the title bar's once Ersa has one, and until then in the arrange menu, beside the others that wait for it. No control is added to the new-session screen for it.

What a person reads is Resume. Nothing Ersa shows calls a session outside Ersa or speaks of importing it or bringing it in. Inside the briefs, what Ersa does when the person picks one is called bringing it in, and the protocol's names for the two requests keep the words they were given.

A session's history is the backend's own session record, read through the adapter, and details only the live stream carries are shown and not stored; Core's operational records go to an app log; Ersa sessions are ordinary backend sessions, launched the way the vendor's own IDE integration launches them (for Claude Code, the user's settings load, `CLAUDE_CODE_ENTRYPOINT` is `ersa`, and inherited Claude variables are cleared); Ersa's own sessions can be resumed elsewhere by id; retention is the backend's, except that the user's Delete deletes the record. The title and the history stay the backend's.

Per session, Core stores what finds it again; the user's arrangement of it (whether it is pinned, its section, whether it is archived, whether it is unseen); and the model, effort and permission mode Core last asked the backend for, each with the time it asked. Core stores the user's sections. The rail's grouping, sort, filter and collapsed groups are user settings in Core. Core stores nothing about a backend-only session.

Core reports the backend's own values: its list of models, a live session's model and permission mode from the stream, and a session's last activity from its record. For a session's model, effort and permission mode, the record's value wins once the record shows a turn that began after Core's request; until then the request stands. What Core reports is also what a relaunch passes.

A workspace stays Ersa's, outside the harness rule: Ersa makes one for every backend it drives, including a backend with no worktree of its own, though a CLI may offer one.

## Consequences

- The context and consequences of ADR 0041 and ADR 0044 still hold, apart from where the list is reached and what it is called. Among them: the rules that told a session started elsewhere from one Ersa started are retired; a session the person resumed from the list holds back the removal of its workspace or project and stays in the rail when its record is gone, as one Ersa started does; a backend-only session keeps no workspace's folder; a person who installed Ersa earlier keeps the sessions they pinned, put in a section, marked unread or ran in Ersa; and which backend id Core shows follows the backend alone.
- The sessions page has two tabs, Active and Archived, and the new-session screen holds the composer alone, as the owner designed it. The arrange menu gains one item, in its last group, where Settings waits for the title bar.
- The Resume list leaves out the sessions Ersa already holds, which are in the rail or on the sessions page. Listing them again would bury the ones a person came for. Claude Desktop's list is described as the sessions started from the CLI; whether it leaves its own out is not recorded. The VS Code extension's history and the CLI's list hold their own sessions, and the owner said "all sessions", so this is a call he can overrule; listing them too would mean choosing one opens the session Ersa holds.
- The list holds every project's sessions, each row naming its project, where the CLI's list starts from one folder and Claude Desktop's holds the whole computer: Ersa can run a session only in a project's workspace.
- The list is reached from any screen, since the menu is there whenever Ersa is connected, and it stands over the session or the new-session screen the window holds, as the settings page does, so leaving it shows what stands behind it. The command sits behind a button named for arranging sessions, where a person may not look for it; keeping ADR 0044's control on the new-session screen until the title bar exists is the alternative the owner can choose. Whether typing `/resume` in the composer should open it too is an open question in FLOW-RESUME-SESSION.
- The title bar's menus are not planned by this record. When they are, Resume a session and Settings move there, and the arrange menu keeps what arranges the rail; whether Developer pane's opener moves too is FLOW-READ-RAW-LOG's open question.
- One conversation the backend continued under several records is still several rows; ADR 0042, proposed, would make it one, and is accepted by superseding this record.
- The same rule holds for every backend and host: a second backend's sessions come from its own listing, and a remote host's are read on that host. Neither is built yet.
- Revisit if people expect a conversation from the terminal to be in the rail without asking, or if a backend offers a supported way to tell which of its conversations belong to which host.
