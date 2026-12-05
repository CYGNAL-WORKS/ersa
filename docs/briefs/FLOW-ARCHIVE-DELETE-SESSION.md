---
id: FLOW-ARCHIVE-DELETE-SESSION
type: flow
title: Archive or delete a session
status: ready
references: [LAY-SHELL, PROTO-CORE-API, FLOW-ORGANIZE-SESSIONS]
adrs: [0017, 0026, 0033, 0038, 0041, 0044]
---

# Archive or delete a session

## Outcome

A session the user is done with is out of the way: archived, it is stopped and hidden but can be read and resumed, and its folder is put away once it holds no unsaved work; deleted, it is gone: its conversation is deleted from the backend too, along with the isolated workspace it alone used and that workspace's branch, unless the branch holds commits that exist nowhere else, which keeps it.

## Trigger

The user chooses **Archive**, **Unarchive** or **Delete** in a tile's menu (`LAY-SHELL`, The rail).

## Steps

1. The user chooses **Archive**, which is unavailable, saying to stop the session first, while the session is starting, working or waiting on the user, or a message is being sent to it. Ersa stops the session, as Stop does, and marks it archived. Its tile leaves the rail unless the rail shows archived sessions (FLOW-ORGANIZE-SESSIONS). Its record stays. Its isolated workspace is put away once it holds no unsaved work: the folder goes, the branch stays, and Resume puts the folder back (FLOW-CLEAN-UP).
2. The user opens an archived session (showing Archived or All). Its transcript reads as usual; in place of the composer is a note that it is archived, with **Resume**. Resume unarchives it and resumes it (FLOW-RESUME-SESSION).
3. The user chooses **Unarchive**. The session is no longer archived and returns to its group, stopped; the next message resumes it.
4. The user chooses **Delete…**, which is unavailable, saying to stop the session first, while the session is starting, working or waiting on the user, or a message is being sent to it. Ersa asks first. The question names the session, says its conversation is deleted for good, naming no backend, and says what else goes with it:
   - For a session alone in an isolated workspace: the workspace's folder is deleted, and its branch, by name, unless the branch holds commits that no other branch or remote holds, when the question says the branch is kept and why. When the folder holds uncommitted or untracked files, ignored files, or commits no branch holds (made on a detached checkout), the question says so and how many, and its confirming button reads as deleting them.
   - For a session whose workspace is put away: no folder is left to delete, and the question says so and what happens to the branch. Alone there, the branch goes or is kept as for any session alone in its workspace. When another session also uses the workspace, the branch stays, and the question says that is why, in place of any other reason for keeping it.
   - For a session in the root workspace, or in a workspace whose folder another session also uses: the files stay, and the question says where. Another session is one of Ersa's: a backend-only session there is not counted (FLOW-RESUME-SESSION).
5. The user confirms. Ersa stops the session, deletes the workspace, and its branch, as step 4 said, deletes the session's record from the backend, and removes the session. Its tile leaves the rail (ADR 0026).
6. Cancelling the question leaves everything as it was.

## Variations and errors

- **Resume is refused**, as when the session's folder is gone (FLOW-RESUME-SESSION-R23) or the branch of a put-away workspace is (FLOW-CLEAN-UP-R04): the session stays archived and Ersa says why; Unarchive still returns it to its group.
- **Deleting fails** (the folder is still in use after Core has tried it for 30 seconds (PROTO-CORE-API-R113), the branch can't be deleted): the session stays in the rail, stopped, its tile saying the deletion failed (`LAY-SHELL`), and Ersa says what failed and offers **Try again**, which asks the question again with what is left, then repeats the deletion from where it stopped. While a step Core gave up on has not ended, Try again is refused and Ersa says something else is changing the session or its folder (PROTO-CORE-API-R107).
- **The workspace changed after the question.** On confirm Ersa stops the session, then checks that what would be lost is what the question described; when anything changed, even with the same counts, Ersa asks again, and the session stays stopped.
- **Ersa stops part way through a delete** (a crash, a restart): when it starts again, a delete the user had confirmed shows as failed and offers Try again; one stopped before the confirmation was checked deleted and marked nothing.
- **The session can't be stopped**: Ersa says so and deletes nothing.
- **Another session leaves the shared workspace** between the question and the confirmation, so deleting this one would now delete the files: Ersa asks again.
- **The active session** archived or deleted by the user in this window: the transcript area shows the new-session screen. A shown session that becomes archived otherwise, as when it is archived in another window, stays shown with the archived note, as an archived session opened on purpose does.
- **At launch**, the window opens the newest session that is not archived, since the rail hides archived ones (FLOW-NEW-SESSION-R54).
- **A session the user brought in** (FLOW-RESUME-SESSION) is archived and deleted as any other, and deleting it deletes it from the backend's own tools too.
- **A session whose conversation the backend carried on under several records** (FLOW-RESUME-SESSION, One conversation under several records): Delete deletes the record the session is on, its conversation's current record, and no earlier one (R16). The earlier records stay the backend's, and the newest of them is then offered on the Resume list with the conversation as it stood there. Whether Delete should take them all is an open question in FLOW-RESUME-SESSION.
- **A backend-only session in the workspace's folder** keeps nothing: when the session being deleted is the last of Ersa's there, the folder goes as step 4 said, after the question about its files. The backend-only session's record stays the backend's, and its folder is gone.
- **The session is open in another process**, such as the backend's own terminal: Ersa has stopped the session by then, since it can't otherwise tell the other process from its own; it says where, deletes nothing, and the session stays stopped, since the other process would go on writing its record.

## Requirements

- ~~**FLOW-ARCHIVE-DELETE-SESSION-R01**~~: retired 2026-11-21 (an archived session's workspace is put away, FLOW-CLEAN-UP-R22), replaced by R12.
- **FLOW-ARCHIVE-DELETE-SESSION-R02**: An archived session shall open read-only: Ersa shall show its transcript and offer Resume in place of the composer, and Core shall refuse to send it a message.
- **FLOW-ARCHIVE-DELETE-SESSION-R03**: When the user unarchives a session, or resumes an archived one and Core accepts the resume, Ersa shall clear its archived mark and keep its pin and section.
- **FLOW-ARCHIVE-DELETE-SESSION-R04**: Before deleting a session, Ersa shall ask the user, saying whether its workspace and its branch will be deleted; how many uncommitted and untracked files, ignored files, and commits no branch holds will be lost with the folder; and, when the branch is kept, that it holds commits that exist nowhere else.
- **FLOW-ARCHIVE-DELETE-SESSION-R05**: When the user confirms, Ersa shall stop the session, delete its isolated workspace's folder when no other session uses that workspace, delete the workspace's branch only when it holds no commit that no other branch or remote holds, and then remove the session; while the session is starting, working or waiting on the user, or a message is being sent to it, Ersa shall offer Delete as unavailable with the reason.
- **FLOW-ARCHIVE-DELETE-SESSION-R06**: Ersa shall never delete, clean or reset a root workspace's files or branch when deleting a session.
- **FLOW-ARCHIVE-DELETE-SESSION-R07**: When deleting the workspace or branch fails, Ersa shall keep the session, stopped, say what failed, and offer to try again.
- **FLOW-ARCHIVE-DELETE-SESSION-R08**: When what a deletion would lose has changed in any way since the user was asked, Ersa shall ask again before deleting.
- **FLOW-ARCHIVE-DELETE-SESSION-R09**: When the user confirms a delete, Ersa shall delete the session's record from its backend, so that neither Ersa, in the rail after a restart or among the backend-only sessions, nor the backend's own tools list it again.
- **FLOW-ARCHIVE-DELETE-SESSION-R10**: When `workspace.changes` reports `unrecorded`, the delete question shall say that commits made on a detached checkout can't be counted and may be lost with the folder, in place of a count of them.
- **FLOW-ARCHIVE-DELETE-SESSION-R12**: When the user archives a session, Ersa shall stop it and mark it archived in Core, keeping its record, its pin and its section; the archive itself shall remove nothing.
- **FLOW-ARCHIVE-DELETE-SESSION-R13**: For a session alone in a workspace that is put away, the delete question shall say that the folder is already removed and what happens to the branch, and the delete shall delete the branch as R05 says and no folder.
- **FLOW-ARCHIVE-DELETE-SESSION-R14**: For a session whose put-away workspace another session also uses, as `workspace.changes` counts them, the delete question shall say that the folder is already removed and that its branch stays because another session uses it, and shall say neither that files stay in a folder nor that the branch holds commits that exist nowhere else.
- **FLOW-ARCHIVE-DELETE-SESSION-R16**: When the user deletes a session, Core shall have the backend's adapter delete the session's own record alone, and no earlier record of its conversation.
- **FLOW-ARCHIVE-DELETE-SESSION-R15**: When the user confirms the delete of a session whose isolated workspace another session also uses, as `workspace.changes` counts them, Ersa shall delete neither the workspace nor its branch, whether the workspace has its folder or is put away.
- **FLOW-ARCHIVE-DELETE-SESSION-R11**: While the session is starting, working or waiting on the user (`claude-desktop/sections-2026-11-09.txt`), or a message is being sent to it, Ersa shall offer Archive as unavailable with the reason, and Core shall refuse `session.set_archived` with `archived: true`.

## Out of scope

- Undoing a delete.
- Selecting several sessions and archiving or deleting them at once, which gets its own planning pass (owner, 2026-11-21).

## Changes

- 2026-12-05: from #837 inbox: `RAIL.md` (The delete question) gives the question's reading state as built: one state whichever read it waits on, `workspace.changes` or the `session.list` that says what stays of the conversation; the conversation's line says only the session's own part goes until the list answers, the confirming button is unavailable, and Cancel keeps focus and closes the dialog as it does when asking. It follows what the question already did while it read `workspace.changes`; DESIGN.md asks every loading state for a deliberate appearance and says no more. A call the owner may overrule. No requirement IDs changed.
- 2026-12-03: for ADR 0042, accepted: a conversation the backend carried on under several records is one session, on its current record. Delete deletes that record and no earlier one; the earlier records stay the backend's (Variations; R16 added). Decided here, the owner can overrule it: deleting every record of the conversation is what a person likely means, but it cannot be undone and would also take a record the rule took for an earlier one by mistake, so the choice that can be undone is made, and the other is FLOW-RESUME-SESSION's open question. No requirement retired or reworded.
- 2026-11-29: for ADR 0044: the briefs' word for a session the backend holds and Ersa does not is backend-only session, where it was outside session (GLOSSARY). R09 reworded for the word alone, its meaning and ID unchanged; no requirement IDs changed.
- 2026-11-28: for ADR 0041 (the owner's decision of 2026-11-28 that Ersa lists only its own sessions): only Ersa's sessions use a workspace, so an outside session in an isolated workspace's folder no longer keeps the folder when the last of Ersa's sessions there is deleted. Nothing unsaved goes unasked: the question still counts the files, and the outside session's record stays the backend's. The cost is that a conversation held in the terminal inside one of Ersa's worktrees loses its folder with the last of Ersa's sessions there. A call the owner can overrule. R05 and R15 keep their words and IDs: "another session" is a session Ersa holds, as it was on 2026-11-15, when a session Ersa listed from the backend's records began to count and R05's meaning was recorded as unchanged; such a conversation is no longer a session of Ersa's, so it no longer counts. The test that cited R05 for one loses that citation. R09 reworded for where Ersa lists the backend's sessions now, among the outside sessions, meaning unchanged; no requirement IDs changed.
- 2026-11-25: from #483 inbox: R05 and R11 named a session that is starting, working or waiting on the user, and not one a message is being sent to, whose tile can still read idle; Core refuses a delete or an archive then (PROTO-CORE-API, Errors: `session_busy`), so the menu offered what Core would refuse. Archive and Delete… are unavailable then too, each with the reason it gives a working session, as #483 built Delete and as Archive and Fork (FLOW-FORK-SESSION-R03) already were. Claude Desktop's recording speaks of a session still working, so the send is Ersa's own call, which the owner can overrule. R05 and R11 reworded to name the send, their IDs unchanged: no test that cites either asserts anything the new wording makes false, and the tests that cite each already cover the send. Steps 1 and 4 follow.
- 2026-11-25: FLOW-CLEAN-UP-R01 is retired for FLOW-CLEAN-UP-R22, which keeps a folder that holds a repository of its own, so the line of the retired R01 names R22. Such a folder counts as holding unsaved work (GLOSSARY), so the Outcome and step 1 stand as worded. No requirement IDs changed.
- 2026-11-25: from #538 inbox: step 4's put-away bullet and its shared-workspace bullet both fit a session whose put-away workspace another session also uses, and saying the files stay would name a folder that is gone. The put-away bullet now covers it: the question says the folder is already removed and that the branch stays because another session uses it (R14), which is what #538 ships. That reason stands in place of R04's, a branch kept for commits that exist nowhere else: the branch stays whatever it holds. The shared-workspace bullet is now about a workspace whose folder exists. That a delete leaves the branch of a workspace another session uses, put away or not, was only in PROTO-CORE-API's prose; it is R15, which Core already meets and #539 pins with a test. R14 and R15 added; R04, R05 and R13 unchanged.
- 2026-11-21: owner's direction of 2026-11-21, to do what Claude Desktop does (`claude-desktop/cleanup-2026-11-20.txt`): an archived session's workspace is put away once it holds no unsaved work, which replaces his decision of 2026-11-05 that it stays (ADR 0038, FLOW-CLEAN-UP). R01 retired for R12, which keeps the record, the pin and the section and leaves the workspace to FLOW-CLEAN-UP; R13 added for deleting a session whose workspace is put away. Reclaiming workspaces leaves Out of scope, since FLOW-CLEAN-UP does it; acting on several sessions at once joins it, until its own planning pass. The refused Resume cites FLOW-RESUME-SESSION-R23, which replaced R03.
- 2026-11-20: from #521 inbox: a folder in use fails the delete only after Core has tried it for 30 seconds (PROTO-CORE-API-R113). No requirement IDs changed.
- 2026-11-19: from #369 inbox: Try again is refused while a step the failed deletion gave up on has not ended (PROTO-CORE-API-R107). No requirement IDs changed.
- 2026-11-15: from #328 inbox: a session started in the backend's own tools counts as another session using a workspace, so deleting a session there leaves the files. Meaning of R05 unchanged; no requirement IDs changed.
- 2026-11-14: owner's decision: the delete question names no backend, as Claude Desktop's names no CLI; "deleted for good" already says it is gone from the backend's own tools. No requirement IDs changed.
- 2026-11-13: a refused Resume's example is now a folder that is gone, since resuming is specified (FLOW-RESUME-SESSION). No requirement IDs changed.
- 2026-11-09: owner's decision from the audit against Claude Desktop: Archive is unavailable while the session is starting, working or waiting on the user, which closes the open question on asking first. R11 added.
- 2026-11-07: from #261 inbox: the active session goes to the new-session screen only when the user archives or deletes it in this window, and launch opens the newest session that is not archived; COMPOSER.md draws the archived note and RAIL.md an archived tile's line two, a refused Archive or Unarchive, and focus when a tile leaves the rail. No requirement IDs changed.
- 2026-11-07: from #252 inbox: a delete refused because the session is open in another process leaves the session stopped. No requirement IDs added or retired.
- 2026-11-07: from #244 inbox: when git has lost a workspace's record, the delete question says commits made on a detached checkout can't be counted (R10).
- 2026-11-06: from #236 inbox: a refused Resume leaves the session archived (PROTO-CORE-API-R43); R03 reworded to say a resume clears the mark once Core accepts it, its meaning kept.
- 2026-11-05: from #174 merge review: R01 names the pin and the section it keeps, since Arrangement now covers more. Meaning unchanged.
- 2026-11-05: owner, before this shipped: Delete deletes the session's conversation and record from the backend, keeps a branch with commits that exist nowhere else, and is unavailable while the session is starting, working or waiting on the user. R04, R05 and R09 reworded; no test cites them.
- 2026-11-05: created from the owner's decisions of 2026-11-05: Archive stops and hides, opens read-only; Delete removes the session, its isolated workspace and branch after a question that names the work lost, never the root workspace (ADR 0026). R01 to R09 added.
