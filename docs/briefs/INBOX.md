# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open



- [ ] 2026-12-04 FLOW-CLEAN-UP: the inactivity sweep judges a session by its record "as `session.list` shows it" (FLOW-CLEAN-UP-R10), and FLOW-RESUME-SESSION-R41 moves a session only "when Core lists" it, so a session whose conversation went on under a newer record would be archived for the earlier record's age. Built meanwhile (#805): the sweep follows conversations before it judges, as `session.list` does, so it judges the newer record.
- [ ] 2026-12-04 FLOW-RESUME-SESSION: R41 says to move to "the most recently active" of several records that carry one session's conversation on, but not what to do when one of them can't be read. Built meanwhile (#805): the session does not move that time, as for a listing that fails, since which is latest is not known; a record that holds no conversation entry counts as earliest, and ties go to the lowest backend id.
- [ ] 2026-12-04 FLOW-RESUME-SESSION: One conversation under several records says a moved session keeps "its place in the rail", but its date created is read from its record, as its title and last activity are, so under the "date created" sort (FLOW-ORGANIZE-SESSIONS-R09) a moved session sorts by its current record's first time and can change place. Built meanwhile (#805): the current record's date, as Core reads every session's; keeping the conversation's first date would need Core to read or store its earliest record's.
