# Inbox

What a planning pass must settle before a branch merges. Do not edit briefs from an implementing session.

**What is a line.** Ask one question of every call you make: does a test of mine assert this, or will one by my plan, and does no brief or design page (`docs/design/`, `CONTENT.md` included) say it? "This" is something a person or a peer can tell apart: what Ersa shows or does, or what it sends, answers, stores or hands to the operating system (a field, id, code, default or text). A test that asserts the opposite of what one of those pages says counts, and so does a requirement your test can't assert as written. When the answer is yes, always write the line, whatever the pull request then waits for: the merge gate exists so that no such call merges ahead of its brief (ADR 0025, ADR 0046). A live check counts as a test, and so does a check you made by hand because no test could reach it; other behavior you built that no test asserts gets its test first, and then the question again. A brief's Built so far reports what is built and asks for nothing, so it never counts as saying it. When you can't tell, write the line.

Two things a test asserts are never a line: a string's exact words, where a brief says what the string must say and the words follow `CONTENT.md`; and a brief's Built so far or anything else your ticket's **Planning on this branch** names, which a planning pass writes without a line (`implement-ticket` step 4). A token you add to `tokens.pending.yaml` and a term the glossary lacks are lines, though no test asserts them.

**What isn't.** Everything else goes in the pull request and holds nothing: a choice a brief leaves to you, under **Calls**; a harness or process proposal, under **Told at the start**; and as a follow-up, a doubt about a brief you built as it reads, or a problem with the ticket.

Format: `- [ ] YYYY-MM-DD BRIEF-ID (or none): what was found and what was done meanwhile.` Every list item in this file is an open entry in that format, under Open; the manifest check fails on any other, since the merge gate would not hold for it.

A planning pass resolves each entry by updating a brief or ADR and then deletes the line. The merge gate holds a pull request while its inbox has any `- [ ]` line (ADR 0025); CI stays green.

## Open





- [ ] 2026-12-06 FLOW-ORGANIZE-SESSIONS: #874 — RAIL.md (Menus) sends focus that follows a moved tile to its group's heading while the group is collapsed, and says nothing of a tile that lands beneath a tile whose tiles beneath are collapsed. Built: focus goes to that tile's count (a collapsed group around it still wins, to its heading).
- [ ] 2026-12-06 FLOW-ORGANIZE-SESSIONS: #874 — RAIL.md (The count) says its accessible name says the figure and how many sit beneath, not what it says while its mark shows. Built: "2 started sessions", led by the mark's own name while it shows ("Needs you 2 started sessions"), as a collapsed heading's count is read.
- [ ] 2026-12-06 FLOW-ORGANIZE-SESSIONS: #874 — No brief says that collapsing a tile's tiles beneath closes a shelf open on one of them. Built: it closes, as it does when a heading folds that tile away.
- [ ] 2026-12-06 FLOW-ORGANIZE-SESSIONS: #874 — `started_by` that comes back on itself (a session naming itself, or two naming each other) can't come from Core (PROTO-CORE-API-R190 keeps it naming a session Core holds, and a start happens after its starting session), but the rail reads Core's list as data. Built: each session of such a line sits in its own place.
