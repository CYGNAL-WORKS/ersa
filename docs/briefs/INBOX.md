# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-12-08 none (DESIGN.md, Motion: Move): #480 keeps a slid tile in view. When the rail rearranges and the tile holding keyboard focus moved, as a tile renamed in a rail sorted by name does, the rail scrolls as little as it can to show it (`scrollIntoView`, nearest), smoothly, or at once with reduced motion. A smooth scroll is the browser's, not a transition, animation or Web Animation, so the gallery can't hold it. Built so; DESIGN.md says neither.
- [ ] 2026-12-08 none (DESIGN.md, Motion: Move; RAIL.md): #480 has archiving and unarchiving rearrange the rail. Where Show takes the tile away, it fades out where it sat as the tiles below slide up; where Show brings it back, it fades in where it lands, as the others make room (motion-settle, motion-ease-in-out). It does not slide in as a new session does. Built so; "Status never moves a tile" lists neither.
- [ ] 2026-12-08 none (DESIGN.md, Motion: Enter and Resize): #480 has a sessions-page row's project name, read after the row is drawn, fade in over motion-settle while its width eases open from nothing, with its gap to the mark held inside it, so the mark moves aside by the ease. A row drawn with its workspace already read shows it at once. Built so; no page says how a row's facts arrive.
