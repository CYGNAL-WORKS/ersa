# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-12-09 LAY-SHELL (The foot; open question on how much of a failed start's output the foot shows and assistive technology reads): #482 built it so the foot's status and alert regions hold the headline alone; the reason sits beside them, is not announced, scrolls within `card-max` and takes keyboard focus (an ink hairline inside). RAIL.md (The foot's problem) should say so. Tests assert it.
- [ ] 2026-12-09 DESIGN.md (Layout, tooltips) and COMPOSER.md (Attachments): #482 built Escape hiding an attachment path's tooltip while focus or the pointer stays, until either leaves and returns; both pages say the tooltip shows "while it has keyboard focus" and should add the dismissal (WCAG 1.4.13). A test asserts it.
- [ ] 2026-12-09 LAY-SHELL (Unseen; Collapsing; the tile's states) and RAIL.md (A tile; A project heading; The count): #482 built an unseen tile saying "Unread" in its name, a fork on its way announced from a status region beside the tile, and a collapsed heading's or count's mark named for its wait ("Needs permission", "Has a question", else "Needs you"; a permission request wins in a mix). The pages say the tile "says so" and a mark carries "the want" without saying how it is heard. Tests assert them.
