# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open


- [ ] 2026-12-10 CMP-TITLE-BAR: TITLE-BAR.md (The window buttons) says the glyphs come "from the system's icon font"; #951 draws them as inline SVG in the shapes of Windows' caption glyphs (Minimize's line, Maximize's square, Restore's two squares, Close's cross), hairline strokes at size-icon-xs, because Segoe Fluent Icons is absent from CI's Linux container, where the gallery baselines would show empty boxes, and from Windows 10. Built as SVG meanwhile.
- [ ] 2026-12-10 CMP-TITLE-BAR: the title bar lies over the tops of the rail, the transcript area and the workbench and under every transient layer, so it needs a stack token: #951 adds pending `stack-title-bar: 1` (tokens.pending.yaml). DESIGN.md's stack comment and Elevation & Depth call the workbench's resize edge "the one lasting layer"; the bar is a second. Built with the pending token meanwhile.
- [ ] 2026-12-10 CMP-TITLE-BAR: a press on a window button or on the bar takes no keyboard focus (it stays where it was, as with Windows' own buttons), and the bar's press selects no text; the brief says only that the window buttons are not in the tab order. #951's DOM test asserts it.
