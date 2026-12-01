# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Assumptions**; and as a follow-up, a doubt about a brief you built as it reads, a problem with the ticket, or a harness or process proposal.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-11-30 FLOW-RESUME-SESSION: R31's change reads which sessions the app log holds a fact for, and no brief says what it does when the app log can't be read whole (a file Core can't open, or a read that fails partway), which today Core logs and passes over; run on such a read, it would forget sessions Ersa ran. #707 forgets none then: it keeps every session R31 would weigh, as it keeps one the app log holds a fact for, and drops the mark as on any other start, so the change still runs once and holds back no later migration. Such a session stays in the rail until the person archives or deletes it. A missing app log counts as read whole.
- [ ] 2026-11-30 FLOW-RESUME-SESSION: R31 keeps a session "in an isolated workspace that no session it keeps refers to" and does not say what happens when several such sessions share that workspace. #707 keeps every one of them, since nothing tells which one to keep and keeping is the side a person can undo, by archiving or deleting.
- [ ] 2026-11-30 ARCH-CORE: no brief says Core keeps a copy of its store before a migration, though it has since migration 3. R31's change deletes rows no later Core can rebuild (a forgotten session's Ersa id and archived mark), so #707 keeps one too: `ersa.db.v15.bak`, a whole copy of the store as it stood at schema 15, written beside `ersa.db` in Ersa's data folder just before the change, and only when the change runs. It is kept indefinitely: nothing in Ersa reads or removes it (uninstalling leaves the data folder, FLOW-CLOSE-AND-QUIT), so it goes only when the person deletes it or the data folder.
