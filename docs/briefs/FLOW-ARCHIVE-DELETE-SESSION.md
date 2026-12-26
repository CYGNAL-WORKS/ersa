---
id: FLOW-ARCHIVE-DELETE-SESSION
type: flow
title: Archive or delete a session
status: ready
references: [LAY-SHELL, PROTO-CORE-API, FLOW-ORGANIZE-SESSIONS]
adrs: [0038, 0042]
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
4. The user chooses **Delete…**, which is unavailable, saying to stop the session first, while the session is starting, working or waiting on the user, or a message is being sent to it. Ersa asks first. The question names the session, says what of its conversation is deleted for good, naming no backend (R17): the whole conversation, or only its latest part when the backend carried it on from earlier records, which stay; until Ersa knows which, only the session's own part. It also says what else goes with it:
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
- **A session whose conversation the backend carried on under several records** (FLOW-RESUME-SESSION, One conversation under several records): Delete deletes the record the session is on, its conversation's current record, and no earlier one (R16). The earlier records stay the backend's, and the question says so (R17). The newest of them is then offered on the Resume list with the conversation as it stood there, while the backend still has it and no session of Ersa's is on it (FLOW-RESUME-SESSION-R40). Whether Delete should take them all is an open question in FLOW-RESUME-SESSION.
- **A backend-only session in the workspace's folder** keeps nothing: when the session being deleted is the last of Ersa's there, the folder goes as step 4 said, after the question about its files. The backend-only session's record stays the backend's, and its folder is gone.
- **The session is open in another process**, such as the backend's own terminal: Ersa has stopped the session by then, since it can't otherwise tell the other process from its own; it says where, deletes nothing, and the session stays stopped, since the other process would go on writing its record. A backend that keeps no register of its open sessions can't say so before the files go: when it then refuses to delete the record, the delete has failed, and the user closes the session there and deletes it again.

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
- **FLOW-ARCHIVE-DELETE-SESSION-R17**: Core shall tell the window, with each session it sends, whether the adapter reported earlier records with the session's record in Core's latest listing of the session's folder, and nothing while it does not know; and the delete question shall say that the whole conversation is deleted for good only when Core says there are none, that its latest part is deleted and its earlier parts aren't when Core says there are, and, while Core does not say, that the session's own part is deleted and any other parts aren't.
- **FLOW-ARCHIVE-DELETE-SESSION-R15**: When the user confirms the delete of a session whose isolated workspace another session also uses, as `workspace.changes` counts them, Ersa shall delete neither the workspace nor its branch, whether the workspace has its folder or is put away.
- **FLOW-ARCHIVE-DELETE-SESSION-R11**: While the session is starting, working or waiting on the user (`claude-desktop/sections-2026-11-09.txt`), or a message is being sent to it, Ersa shall offer Archive as unavailable with the reason, and Core shall refuse `session.set_archived` with `archived: true`.

## Out of scope

- Undoing a delete.
- Selecting several sessions and archiving or deleting them at once, which gets its own planning pass (owner, 2026-11-21).
