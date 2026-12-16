# Inbox

What a planning pass must settle before a branch merges.

**What is a line.** Something a brief or a design page (`docs/design/`, `CONTENT.md` included) says that your change can't be built on as it stands: your test asserts the opposite, a requirement can't be built or asserted as written, or two of them conflict. Another session may rely on it, so a session that is not building your ticket settles it (ADR 0054). Write the line whatever the pull request then waits for, build on the answer it states meanwhile, and leave the requirement itself as it is. When you can't tell whether a page is silent or says otherwise, write the line.

**What isn't.** Behavior no page mentions: decide it and add it to the brief yourself (`docs/agents/briefs.md`, Changing a brief). Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-12-15 FLOW-NEW-SESSION: the Open question on leaving the new-session screen while a start runs. The window holds the screen while a first message is on its way: New session, a tile, View all, Settings and Resume a session do nothing until the start ends. COMPOSER.md, The first send, says that "choosing a tile, New session, View all, Resume a session or Settings meanwhile shows that at once", which reads against this. Built as the window already does: the first message and its start row stay on the screen until the start ends.
