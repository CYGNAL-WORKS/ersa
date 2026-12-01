# 0041: Ersa lists only its own sessions, and a session from the backend's own tools is brought in

- Status: superseded by 0044
- Date: 2026-11-28
- Supersedes: 0033
- Related briefs: FLOW-RESUME-SESSION, PROTO-CORE-API, PROTO-CLAUDE-CODE-STREAM, FLOW-ORGANIZE-SESSIONS, FLOW-ARCHIVE-DELETE-SESSION, FLOW-CLEAN-UP, ARCH-CORE, LAY-SHELL

## Context

Since ADR 0017, Ersa has listed every session a backend recorded for a project's folders, those started in the backend's own tools included, as tiles like any other. On 2026-11-28 the owner installed the daily build fresh and added a project folder: five sessions he had never started in Ersa appeared in the rail at once. Four carried one title, being one conversation the backend had continued under new records; one was open in another tool and read "Ended". He could not tell why they were there. His decision the same day: "Ersa should only list its own sessions. We have an entry point into everything else by using the 'resume' feature as part of the CLI. With that we can take a session started in Claude and 'resume' it in Ersa."

The vendor's desktop app works this way, by its documentation, which was read and not observed in the app. It says the desktop app, the web app and the VS Code extension each keep their own session list, and it describes how the person brings a session started in the CLI into the desktop app: a command in the terminal, or `/resume` in the app, which lists the CLI's sessions on the computer for the person to choose from, and continues the same session, not a copy (`claude-desktop/resume-cli-session-2026-11-28.txt`). Nothing in it says a CLI session shows in the desktop app's list unasked. What the VS Code extension's list holds of the CLI's sessions is not established (`claude-code-vscode/session-history-2026-11-28.txt`).

## Options considered

1. **Keep listing everything** (ADR 0033 as it stood): nothing to find, since every conversation is already a tile. A person's rail fills with conversations they did not start there, and one conversation can be several tiles.
2. **List everything, in a group of its own**: the same tiles, set apart. Still shows unasked what the person did not put there, and keeps every rule that tells the two kinds of session apart.
3. **List only Ersa's own sessions, and offer the rest in the backend's own list when the person asks**: the rail holds what the person started, forked or chose. One more step to continue a conversation from the terminal. This is what Claude Desktop does.

## Decision

Option 3 (owner's decision, 2026-11-28).

Ersa has a session for a conversation it started, one it forked, and one the person brought in. A conversation a backend holds for the folders of the person's projects that Ersa has no session for is an outside session. Ersa shows outside sessions in one place only, a list the person opens to resume one, which is the backend's own list for those folders with what the backend's own list hides left out. Bringing one in makes it a session like any other, in the workspace whose folder it ran in; nothing is copied, and the backend's own tools still find it. Only Ersa's sessions use a workspace, hold back its removal, or are counted anywhere.

ADR 0033's decision otherwise stands, restated here so this record is whole: a session's history is the backend's own session record, read through the adapter, and details only the live stream carries are shown and not stored; Core's operational records go to an app log; Ersa sessions are ordinary backend sessions, launched the way the vendor's own IDE integration launches them (for Claude Code, the user's settings load, `CLAUDE_CODE_ENTRYPOINT` is `ersa`, and inherited Claude variables are cleared); Ersa's own sessions can be resumed elsewhere by id; retention is the backend's, except that the user's Delete deletes the record. The title and the history stay the backend's.

Per session, Core stores what finds it again; the user's arrangement of it (whether it is pinned, its section, whether it is archived, whether it is unseen); and the model, effort and permission mode Core last asked the backend for, each with the time it asked. Core stores the user's sections. The rail's grouping, sort, filter and collapsed groups are user settings in Core. Core stores nothing about an outside session.

Core reports the backend's own values: its list of models, a live session's model and permission mode from the stream, and a session's last activity from its record. For a session's model, effort and permission mode, the record's value wins once the record shows a turn that began after Core's request; until then the request stands. What Core reports is also what a relaunch passes.

A workspace stays Ersa's, outside the harness rule: Ersa makes one for every backend it drives, including a backend with no worktree of its own, though a CLI may offer one.

## Consequences

- ADR 0033's context and consequences still hold, apart from what they say of a session started elsewhere and first listed by Ersa, which no longer happens: among them that Delete is the one exception to retention being the backend's and that a change made in the terminal shows in Ersa and carries into a session's next launch. ADR 0017's finding stands too: a session moves freely between Ersa and the backend's own tools, by the person's choice in each direction.
- The rules that told a session started elsewhere from one Ersa started are retired: no session is forgotten when its workspace or project is removed, none leaves the list because its record is gone, and none is added by listing. A session brought in is stored, arranged, archived, deleted and counted as any other.
- A session whose record the backend's retention removed stays in the rail with no history, whoever started it, until the person deletes it. What such a session should show is an open question for every session alike.
- An outside session does not keep a workspace's folder. Deleting the last of Ersa's sessions in an isolated workspace removes the folder after the usual question about its files, archiving them puts it away, and a workspace none of Ersa's sessions refers to is a leftover, even when a conversation in the backend's own tools ran there. That conversation's record stays the backend's; nothing unsaved is removed unasked (ADR 0038). Ersa no longer reads a backend's records to decide what a folder is used for.
- A session the person brought in holds back the removal of its workspace or project, as one Ersa started does. Sessions Ersa merely listed did not (the owner's decision of 2026-11-13), and that still holds for outside sessions, which Ersa does not hold at all.
- A person who installed Ersa before this keeps every session they pinned, put in a section, marked unread or ran in Ersa. The ones Ersa listed and they never touched leave the rail, their records untouched, and are offered as outside sessions when their workspace is ready; one whose going would leave an isolated workspace with no session stays, so the change itself removes no folder.
- Which backend id Core shows for a session follows the backend alone, not who started the session, so Core keeps no mark of where a session came from.
- The list is reached from the sessions page, on a tab of its own. Claude Desktop reaches its list by a command typed where a message is written; Ersa's composer has no commands of its own, and whether the new-session screen offers the list too is the owner's to say.
- The backend still owns the list. Ersa adds no grouping the backend's own list lacks: a conversation continued under several records is several rows. The CLI's picker gives each session ID a row of its own; how it shows a continued conversation is not recorded (`claude-code/session-picker-2026-11-28.txt`).
- The same rule holds for every backend and host: a second backend's outside sessions come from its own listing, and a remote host's are read on that host. Neither is built yet.
- Revisit if people expect a conversation from the terminal to be in the rail without asking, or if a backend offers a supported way to tell which of its conversations belong to which host.
